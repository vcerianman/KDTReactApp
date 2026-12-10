import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
    useQuery,
    useInfiniteQuery,
    useQueryClient
} from '@tanstack/react-query';
import './Communication.css';
import NavBar from './NavBar';
import Notification from './Notification';
import request from './api/Request';
import ReloadButton, { useReloadTimeout } from './ReloadButton';
import { resolveUserAvatar, getProjectStatusClass } from './utils';
import useCurrentUser, { DEFAULT_AVATAR_URL } from './useCurrentUser';
import {
    uploadPostImages,
    deleteMediaFile,
    PLACEHOLDER_IMAGE_URL,
    PLACEHOLDER_IMAGE_PUBLIC_ID
} from './api/cloudinaryUpload';

const ALLOWED_POST_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_POST_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_POST_IMAGES = 4;

function validateSelectedPostImages(rawFiles, currentCount, onError) {
    const remainingSlots = Math.max(0, MAX_POST_IMAGES - currentCount);
    if (remainingSlots === 0) return [];

    const validFiles = [];
    for (const file of Array.from(rawFiles || [])) {
        if (!ALLOWED_POST_IMAGE_TYPES.includes(file.type)) {
            onError?.('Images must be PNG, JPG, or WebP.');
            continue;
        }
        if (file.size > MAX_POST_IMAGE_BYTES) {
            onError?.(`"${file.name}" exceeds the 5 MB limit.`);
            continue;
        }
        validFiles.push(file);
        if (validFiles.length >= remainingSlots) break;
    }
    return validFiles;
}

function extractClipboardImageFiles(clipboardData) {
    if (!clipboardData) return [];
    const files = [];
    const items = Array.from(clipboardData.items || []);
    for (const item of items) {
        if (item.kind === 'file') {
            const file = item.getAsFile();
            if (file) files.push(file);
        }
    }
    if (files.length === 0 && clipboardData.files?.length) {
        files.push(...Array.from(clipboardData.files));
    }
    return files;
}

function buildAttachmentPreviews(files, currentCount) {
    const remainingSlots = Math.max(0, MAX_POST_IMAGES - currentCount);
    if (remainingSlots === 0 || !files || files.length === 0) return [];
    return files.slice(0, remainingSlots).map((file, idx) => ({
        id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 8)}`,
        url: URL.createObjectURL(file),
        name: file.name || `pasted-image-${Date.now()}-${idx}.png`,
        file
    }));
}

function addValidatedImageFiles(rawFiles, setImages, currentCount, onError) {
    if (currentCount >= MAX_POST_IMAGES) {
        onError?.(`Maximum ${MAX_POST_IMAGES} images allowed.`);
        return false;
    }
    const validFiles = validateSelectedPostImages(rawFiles, currentCount, onError);
    if (validFiles.length === 0) return false;

    setImages((prev) => {
        const toAdd = buildAttachmentPreviews(validFiles, prev.length);
        return toAdd.length > 0 ? [...prev, ...toAdd] : prev;
    });
    return true;
}

async function uploadAndFormatPostImages(imageFiles) {
    if (!imageFiles || imageFiles.length === 0) return [];
    const uploadedImages = await uploadPostImages(imageFiles.slice(0, MAX_POST_IMAGES));
    return uploadedImages.map((img, idx) => ({
        image_url: img.url,
        public_id: img.publicId || '',
        display_order: Math.min(idx, 3)
    }));
}

function PostImagesGrid({ images, keyPrefix, className = '', onImageClick }) {
    if (!Array.isArray(images) || images.length === 0) return null;
    const count = Math.min(images.length, MAX_POST_IMAGES);
    return (
        <div className={`post-images-grid post-images-count-${count}${className ? ` ${className}` : ''}`}>
            {images.slice(0, MAX_POST_IMAGES).map((img, idx) => {
                const rawSrc = typeof img === 'string'
                    ? img
                    : (img?.image_url || img?.url || img?.imageUrl || img?.src || '');
                const imgSrc = typeof rawSrc === 'string' && rawSrc.trim()
                    ? rawSrc.trim()
                    : PLACEHOLDER_IMAGE_URL;
                const altText = `Attachment ${idx + 1}`;
                return (
                    <button
                        key={`${keyPrefix}-img-${img?.post_id ?? idx}-${idx}`}
                        type="button"
                        className="post-image-item"
                        onClick={(e) => {
                            const activeImg = e.currentTarget.querySelector('img');
                            const activeSrc = activeImg?.currentSrc || activeImg?.src || imgSrc;
                            onImageClick?.(activeSrc, altText, e.currentTarget);
                        }}
                        title="Click to view full image"
                        aria-label={`Expand ${altText}`}
                    >
                        <img
                            src={imgSrc}
                            alt={altText}
                            onError={(e) => {
                                e.currentTarget.onerror = null;
                                e.currentTarget.src = PLACEHOLDER_IMAGE_URL;
                            }}
                        />
                    </button>
                );
            })}
        </div>
    );
}

function computeLightboxTargetRect(naturalWidth, naturalHeight) {
    const maxW = window.innerWidth * 0.9;
    const maxH = window.innerHeight * 0.9;
    const ratio = naturalWidth > 0 && naturalHeight > 0 ? naturalWidth / naturalHeight : 1;
    let width = maxW;
    let height = width / ratio;
    if (height > maxH) {
        height = maxH;
        width = height * ratio;
    }
    return {
        left: (window.innerWidth - width) / 2,
        top: (window.innerHeight - height) / 2,
        width,
        height
    };
}

function ImageLightboxModal({ lightbox, onClosed }) {
    const [phase, setPhase] = useState('entering');
    const [rect, setRect] = useState(() => lightbox?.sourceRect || { left: 0, top: 0, width: 0, height: 0 });
    const phaseRef = useRef('entering');
    const dimsRef = useRef({ w: lightbox?.naturalWidth || 0, h: lightbox?.naturalHeight || 0 });
    const closeTimerRef = useRef(null);

    const triggerClose = useCallback(() => {
        if (!lightbox || phaseRef.current === 'closing') return;
        phaseRef.current = 'closing';
        setPhase('closing');

        let returnRect = lightbox.sourceRect;
        if (lightbox.sourceEl && document.body.contains(lightbox.sourceEl)) {
            const liveRect = lightbox.sourceEl.getBoundingClientRect();
            returnRect = {
                left: liveRect.left,
                top: liveRect.top,
                width: liveRect.width,
                height: liveRect.height
            };
        }
        setRect(returnRect);

        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
        closeTimerRef.current = setTimeout(() => {
            onClosed();
        }, 320);
    }, [lightbox, onClosed]);

    useEffect(() => {
        if (!lightbox) return undefined;
        phaseRef.current = 'entering';
        setPhase('entering');
        setRect(lightbox.sourceRect);
        dimsRef.current = { w: lightbox.naturalWidth || 0, h: lightbox.naturalHeight || 0 };

        let raf1 = 0;
        let raf2 = 0;
        raf1 = requestAnimationFrame(() => {
            raf2 = requestAnimationFrame(() => {
                if (phaseRef.current === 'closing') return;
                phaseRef.current = 'open';
                setPhase('open');
                setRect(computeLightboxTargetRect(dimsRef.current.w, dimsRef.current.h));
            });
        });

        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                triggerClose();
            }
        };
        const handleResize = () => {
            if (phaseRef.current === 'open') {
                setRect(computeLightboxTargetRect(dimsRef.current.w, dimsRef.current.h));
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        window.addEventListener('resize', handleResize);

        return () => {
            cancelAnimationFrame(raf1);
            cancelAnimationFrame(raf2);
            if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
            window.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('resize', handleResize);
        };
    }, [lightbox, triggerClose]);

    if (!lightbox) return null;

    return createPortal(
        <div
            className={`image-lightbox-overlay${phase === 'open' ? ' open' : ''}`}
            onClick={triggerClose}
            role="dialog"
            aria-modal="true"
            aria-label="Expanded image preview"
        >
            <button
                type="button"
                className="image-lightbox-close-btn"
                onClick={(e) => {
                    e.stopPropagation();
                    triggerClose();
                }}
                title="Close"
                aria-label="Close expanded image"
            >
                &times;
            </button>

            <div
                className="image-lightbox-stage"
                style={{
                    left: `${rect.left}px`,
                    top: `${rect.top}px`,
                    width: `${rect.width}px`,
                    height: `${rect.height}px`
                }}
                onClick={(e) => e.stopPropagation()}
            >
                <img
                    src={lightbox.src || PLACEHOLDER_IMAGE_URL}
                    alt={lightbox.alt || 'Expanded attachment'}
                    onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src = PLACEHOLDER_IMAGE_URL;
                    }}
                    onLoad={(e) => {
                        const nw = e.currentTarget.naturalWidth;
                        const nh = e.currentTarget.naturalHeight;
                        if (nw && nh && (nw !== dimsRef.current.w || nh !== dimsRef.current.h)) {
                            dimsRef.current = { w: nw, h: nh };
                            if (phaseRef.current === 'open') {
                                setRect(computeLightboxTargetRect(nw, nh));
                            }
                        }
                    }}
                />
            </div>
        </div>,
        document.body
    );
}

function normalizePostImages(rawImages, postId = null) {
    if (!Array.isArray(rawImages)) return [];
    return [...rawImages]
        .sort((a, b) => {
            const orderA = typeof a === 'object' && a !== null ? (a.display_order ?? a.displayOrder ?? 0) : 0;
            const orderB = typeof b === 'object' && b !== null ? (b.display_order ?? b.displayOrder ?? 0) : 0;
            return Number(orderA) - Number(orderB);
        })
        .map((img, idx) => {
            if (img === null || img === undefined) return null;
            if (typeof img === 'string') {
                const trimmed = img.trim();
                return {
                    post_id: postId,
                    image_url: trimmed || PLACEHOLDER_IMAGE_URL,
                    public_id: trimmed ? '' : PLACEHOLDER_IMAGE_PUBLIC_ID,
                    display_order: idx
                };
            }
            const rawUrl = img?.image_url || img?.url || img?.imageUrl || img?.src || '';
            const imageUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';
            return {
                post_id: img?.post_id ?? img?.postId ?? postId,
                image_url: imageUrl || PLACEHOLDER_IMAGE_URL,
                public_id: img?.public_id || img?.publicId || (imageUrl ? '' : PLACEHOLDER_IMAGE_PUBLIC_ID),
                display_order: img?.display_order ?? img?.displayOrder ?? idx
            };
        })
        .filter(Boolean)
        .slice(0, 4);
}

function parsePagedPostsResponse(res, pageSize = 10) {
    const items = Array.isArray(res)
        ? res
        : (Array.isArray(res?.items)
            ? res.items
            : (Array.isArray(res?.posts)
                ? res.posts
                : (Array.isArray(res?.replies)
                    ? res.replies
                    : (Array.isArray(res?.content)
                        ? res.content
                        : (Array.isArray(res?.data) ? res.data : [])))));

    const nextCursor = res?.nextCursor ?? res?.next_cursor ?? null;
    const hasMore = typeof res?.hasMore === 'boolean'
        ? res.hasMore
        : (typeof res?.has_more === 'boolean'
            ? res.has_more
            : (nextCursor !== null && nextCursor !== undefined && items.length >= pageSize));
    const rawTotal = res?.total ?? res?.totalCount ?? res?.totalElements ?? res?.count ?? null;
    const totalCount = typeof rawTotal === 'number' && !Number.isNaN(rawTotal) ? rawTotal : null;

    return { items, nextCursor, hasMore, totalCount };
}

function sortRepliesChronological(replies) {
    if (!Array.isArray(replies)) return [];
    return [...replies].sort((a, b) => {
        if (Boolean(a?._optimistic) !== Boolean(b?._optimistic)) {
            return a?._optimistic ? 1 : -1;
        }
        const idA = Number(a?.id);
        const idB = Number(b?.id);
        if (!Number.isNaN(idA) && !Number.isNaN(idB) && idA !== idB) {
            return idA - idB;
        }
        const timeA = a?.created_at ? new Date(a.created_at).getTime() : NaN;
        const timeB = b?.created_at ? new Date(b.created_at).getTime() : NaN;
        if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
            return timeA - timeB;
        }
        return 0;
    });
}

function insertReplyIntoPages(oldData, newReply, requestStartTime = 0) {
    if (!oldData || !Array.isArray(oldData.pages) || oldData.pages.length === 0) {
        return {
            pages: [{ replies: [newReply], nextCursor: null, hasMore: false, totalCount: 1 }],
            pageParams: [null]
        };
    }

    const allReplies = oldData.pages.flatMap((p) => p?.replies || []);
    const targetId = newReply?.id !== undefined && newReply?.id !== null ? String(newReply.id) : '';

    if (targetId && !newReply._optimistic && allReplies.some((r) => String(r.id) === targetId)) {
        return {
            ...oldData,
            pages: oldData.pages.map((page) => ({
                ...page,
                replies: (page.replies || []).map((r) =>
                    String(r.id) === targetId ? { ...r, ...newReply, _optimistic: false } : r
                )
            }))
        };
    }

    const optimisticIdx = allReplies.findIndex((r) =>
        r._optimistic &&
        String(r.content || '').trim() === String(newReply.content || '').trim() &&
        String(r.authorId || '') === String(newReply.authorId || '')
    );
    if (optimisticIdx !== -1) {
        const optId = String(allReplies[optimisticIdx].id);
        return {
            ...oldData,
            pages: oldData.pages.map((page) => ({
                ...page,
                replies: (page.replies || []).map((r) =>
                    String(r.id) === optId ? { ...newReply, _optimistic: false } : r
                )
            }))
        };
    }

    if (newReply._optimistic && allReplies.some((r) =>
        (r._receivedAt || 0) >= requestStartTime &&
        String(r.content || '').trim() === String(newReply.content || '').trim() &&
        String(r.authorId || '') === String(newReply.authorId || '')
    )) {
        return oldData;
    }

    const pages = oldData.pages.map((page, idx) => {
        const nextTotal = typeof page.totalCount === 'number' ? page.totalCount + 1 : page.totalCount;
        if (idx === 0) {
            return { ...page, totalCount: nextTotal, replies: [newReply, ...(page.replies || [])] };
        }
        return nextTotal !== page.totalCount ? { ...page, totalCount: nextTotal } : page;
    });

    return { ...oldData, pages };
}

function formatTimestamp(ts) {
    if (!ts) return 'Just now';
    try {
        const d = new Date(ts);
        if (isNaN(d.getTime())) return String(ts);
        const now = new Date();
        const diffMs = now - d;
        const diffMins = Math.floor(diffMs / 60000);
        if (diffMins < 1) return 'Just now';
        if (diffMins < 60) return `${diffMins}m ago`;
        const diffHours = Math.floor(diffMins / 60);
        if (diffHours < 24) return `${diffHours}h ago`;
        const diffDays = Math.floor(diffHours / 24);
        if (diffDays === 1) return 'Yesterday';
        if (diffDays < 7) return `${diffDays}d ago`;
        return d.toLocaleDateString();
    } catch (e) {
        return String(ts);
    }
}

// Helper to resolve the numeric User ID of any author
function resolveAuthorUserId(authorId, username, fullname, usersMap = {}) {
    const prof = resolveAuthorProfile(authorId, username, fullname, usersMap);
    return prof.id;
}

// Helper to resolve full author profile details (id, fullname, username)
function resolveAuthorProfile(authorId, username, fallbackName, usersMap = {}) {
    const rawUname = String(username || '').trim();
    const rawFname = String(fallbackName || '').trim();
    const rawId = String(authorId || '').trim();

    // 1. Check in dynamic usersMap
    const matched =
        (rawId && usersMap[rawId]) ||
        (rawUname && usersMap[rawUname.toLowerCase()]) ||
        (rawFname && usersMap[rawFname.toLowerCase()]);

    if (matched) {
        if (typeof matched === 'object') {
            return {
                id: String(matched.id || '1'),
                fullname: matched.fullname || matched.fullName || matched.name || matched.username || fallbackName || 'User',
                username: matched.username || username || fallbackName || 'User'
            };
        } else if (typeof matched === 'string' && /^\d+$/.test(matched)) {
            return {
                id: matched,
                fullname: rawFname || rawUname || 'User',
                username: rawUname || rawFname || 'User'
            };
        }
    }

    // 2. Comprehensive static user directory mapping
    const staticDirectory = {
        '1': { id: '1', fullname: 'KDT', username: 'KDT' },
        'kdt': { id: '1', fullname: 'KDT', username: 'KDT' },
        '2': { id: '2', fullname: 'Khang nig', username: 'Khanig' },
        'khanig': { id: '2', fullname: 'Khang nig', username: 'Khanig' },
        'khang nig': { id: '2', fullname: 'Khang nig', username: 'Khanig' },
        '3': { id: '3', fullname: 'Ngo Lo Do', username: 'NgoDo' },
        'ngodo': { id: '3', fullname: 'Ngo Lo Do', username: 'NgoDo' },
        'ngo lo do': { id: '3', fullname: 'Ngo Lo Do', username: 'NgoDo' },
        '4': { id: '4', fullname: 'Eternal DESTROYER', username: 'EternalDestroyer' },
        'eternaldestroyer': { id: '4', fullname: 'Eternal DESTROYER', username: 'EternalDestroyer' },
        'eternal destroyer': { id: '4', fullname: 'Eternal DESTROYER', username: 'EternalDestroyer' },
        '5': { id: '5', fullname: 'Code master', username: 'COdemaster' },
        'codemaster': { id: '5', fullname: 'Code master', username: 'COdemaster' },
        'code master': { id: '5', fullname: 'Code master', username: 'COdemaster' },
        '6': { id: '6', fullname: 'For ever', username: 'FOREVERuser' },
        'foreveruser': { id: '6', fullname: 'For ever', username: 'FOREVERuser' },
        'for ever': { id: '6', fullname: 'For ever', username: 'FOREVERuser' },
        '7': { id: '7', fullname: 'alecicrivers', username: 'AlecicRivers' },
        'alecicrivers': { id: '7', fullname: 'alecicrivers', username: 'AlecicRivers' },
        '8': { id: '8', fullname: 'gart king', username: 'GartKing' },
        'gartking': { id: '8', fullname: 'gart king', username: 'GartKing' },
        'gart king': { id: '8', fullname: 'gart king', username: 'GartKing' },
        '9': { id: '9', fullname: 'vcerianman', username: 'vcerianman' },
        'vcerianman': { id: '9', fullname: 'vcerianman', username: 'vcerianman' },
        '10': { id: '10', fullname: 'Im banned', username: 'Imbanned' },
        'imbanned': { id: '10', fullname: 'Im banned', username: 'Imbanned' },
        'im banned': { id: '10', fullname: 'Im banned', username: 'Imbanned' },
        '11': { id: '11', fullname: 'CreatedUser', username: 'CreatedUser' },
        'createduser': { id: '11', fullname: 'CreatedUser', username: 'CreatedUser' }
    };

    const staticMatch =
        (rawId && staticDirectory[rawId]) ||
        (rawUname && staticDirectory[rawUname.toLowerCase()]) ||
        (rawFname && staticDirectory[rawFname.toLowerCase()]);

    if (staticMatch) {
        return staticMatch;
    }

    // 3. Fallback
    const fallbackId = (rawId && /^\d+$/.test(rawId)) ? rawId : '1';
    return {
        id: fallbackId,
        fullname: rawFname || rawUname || 'User',
        username: rawUname || rawFname || 'User'
    };
}

// Modal for Viewing Project Users (matching AdminPanel.jsx)
function ProjectUsersModal({ isOpen, onClose, title, users, usersMap }) {
    const [searchQuery, setSearchQuery] = useState('');

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && isOpen) {
                onClose();
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const filteredUsers = (users || []).filter(u => {
        const query = searchQuery.toLowerCase().trim();
        if (!query) return true;
        const full = `${u.fullname || ''} ${u.username || ''}`.toLowerCase();
        return full.includes(query);
    });

    return (
        <div className="communication-modal-overlay" onClick={onClose}>
            <div className="project-users-modal-card" onClick={(e) => e.stopPropagation()}>
                <div className="project-users-modal-header">
                    <h3 className="project-users-modal-title">{title}</h3>
                    <div className="project-users-header-right">
                        <div className="project-users-search-box">
                            <svg className="project-users-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="#888">
                                <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
                            </svg>
                            <input
                                type="text"
                                className="project-users-search-input"
                                placeholder="search"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                autoFocus
                            />
                        </div>
                        <button
                            type="button"
                            className="communication-modal-close"
                            aria-label="Close"
                            onClick={onClose}
                        >
                            &times;
                        </button>
                    </div>
                </div>

                <div className="project-users-list-scroll">
                    {filteredUsers.length > 0 ? (
                        filteredUsers.map((u, idx) => {
                            const uId = resolveAuthorUserId(u.id || u.userId, u.username, u.fullname, usersMap);
                            return (
                                <Link
                                    key={u.id || idx}
                                    to={`/profile/${uId}`}
                                    className="project-user-item-row"
                                    onClick={onClose}
                                    title={`View profile of ${u.fullname || u.username} (ID: ${uId})`}
                                >
                                    <img
                                        src={resolveUserAvatar(u)}
                                        alt={u.fullname || u.username}
                                        className="project-user-item-avatar"
                                        onError={(e) => {
                                            e.target.onerror = null;
                                            e.target.src = DEFAULT_AVATAR_URL;
                                        }}
                                    />
                                    <div className="project-user-item-info">
                                        <span className="project-user-item-fullname">{u.fullname || u.username || 'User'}</span>
                                        <span className="project-user-item-username">@{u.username || 'user'}</span>
                                    </div>
                                </Link>
                            );
                        })
                    ) : (
                        <div className="project-users-empty-text">No users found...</div>
                    )}
                </div>
            </div>
        </div>
    );
}

// Message Options Dropdown Menu ("...")
function MessageOptionsMenu({ isAuthor, canDelete, onOpenInfo, onEdit, onDelete, onReport }) {
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const menuRef = useRef(null);

    useEffect(() => {
        const handleOutsideClick = (e) => {
            if (menuRef.current && !menuRef.current.contains(e.target)) {
                setIsMenuOpen(false);
            }
        };
        document.addEventListener('click', handleOutsideClick);
        return () => {
            document.removeEventListener('click', handleOutsideClick);
        };
    }, []);

    return (
        <div className="msg-options-menu" ref={menuRef}>
            <button
                type="button"
                className="msg-dots-btn"
                title="Options"
                aria-label="Options"
                onClick={(e) => {
                    e.stopPropagation();
                    setIsMenuOpen(prev => !prev);
                }}
            >
                <span className="dot-square"></span>
                <span className="dot-square"></span>
                <span className="dot-square"></span>
            </button>
            <div className={`msg-options-dropdown-menu ${isMenuOpen ? 'show' : ''}`}>
                <button
                    type="button"
                    className="msg-options-menu-item"
                    onClick={(e) => {
                        e.stopPropagation();
                        setIsMenuOpen(false);
                        onOpenInfo();
                    }}
                >
                    View info
                </button>
                {isAuthor && (
                    <button
                        type="button"
                        className="msg-options-menu-item"
                        onClick={(e) => {
                            e.stopPropagation();
                            setIsMenuOpen(false);
                            onEdit();
                        }}
                    >
                        Edit
                    </button>
                )}
                {canDelete && (
                    <button
                        type="button"
                        className="msg-options-menu-item msg-options-menu-item-danger"
                        style={{ color: '#d93025' }}
                        onClick={(e) => {
                            e.stopPropagation();
                            setIsMenuOpen(false);
                            onDelete && onDelete();
                        }}
                    >
                        Delete
                    </button>
                )}
                <button
                    type="button"
                    className="msg-options-menu-item msg-options-menu-item-danger"
                    onClick={(e) => {
                        e.stopPropagation();
                        setIsMenuOpen(false);
                        onReport();
                    }}
                >
                    Report
                </button>
            </div>
        </div>
    );
}

// Modal for Viewing Message Info (matching Profile.jsx stats modal design)
function MessageInfoModal({ isOpen, onClose, info }) {
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && isOpen) {
                onClose();
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen, onClose]);

    if (!isOpen || !info) return null;

    return (
        <div className="communication-modal-overlay" onClick={onClose}>
            <div className="stats-modal-card" onClick={(e) => e.stopPropagation()}>
                <div className="stats-modal-header">
                    <h3 className="stats-modal-title">{info.type === 'reply' ? 'Reply Info' : 'Post Info'}</h3>
                    <button
                        type="button"
                        className="stats-modal-close"
                        title="Close"
                        aria-label="Close"
                        onClick={onClose}
                    >
                        &times;
                    </button>
                </div>
                <div className="stats-modal-body">
                    <div className="stats-item">
                        <strong>Full name:</strong>
                        <span>{info.fullname || 'User'}</span>
                    </div>
                    <div className="stats-item">
                        <strong>Username:</strong>
                        <span>@{info.username || 'user'}</span>
                    </div>
                    <div className="stats-item">
                        <strong>Project tied to:</strong>
                        <span>{info.project || 'Global Discussion'}</span>
                    </div>
                    <div className="stats-item">
                        <strong>Time created:</strong>
                        <span>{info.timestamp || 'Just now'}</span>
                    </div>
                </div>
            </div>
        </div>
    );
}

// Modal for Editing a Post
function EditPostModal({ isOpen, onClose, onSave, post, isSubmitting }) {
    const [title, setTitle] = useState('');
    const [content, setContent] = useState('');

    useEffect(() => {
        if (post) {
            setTitle(post.title || '');
            setContent(post.content || '');
        }
    }, [post]);

    if (!isOpen || !post) return null;

    const handleSubmit = (e) => {
        e.preventDefault();
        if (!title.trim() || !content.trim()) return;
        onSave(post.id, title.trim(), content.trim());
    };

    return (
        <div className="communication-modal-overlay" onClick={onClose}>
            <div className="communication-modal-card" onClick={(e) => e.stopPropagation()}>
                <div className="communication-modal-header">
                    <h3 className="communication-modal-title">Edit Post</h3>
                    <button type="button" className="communication-modal-close" onClick={onClose}>&times;</button>
                </div>
                <form onSubmit={handleSubmit}>
                    <div className="form-group">
                        <label className="form-label">Post Title *</label>
                        <input
                            type="text"
                            className="form-input"
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                            required
                            autoFocus
                        />
                    </div>
                    <div className="form-group">
                        <label className="form-label">Post Content *</label>
                        <textarea
                            className="form-textarea"
                            rows={4}
                            value={content}
                            onChange={(e) => setContent(e.target.value)}
                            required
                        />
                    </div>
                    <div className="modal-btn-row">
                        <button type="button" className="btn-modal-cancel" onClick={onClose}>
                            Cancel
                        </button>
                        <button type="submit" className="btn-modal-submit" disabled={isSubmitting}>
                            {isSubmitting ? 'Saving...' : 'Save Changes'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

// Modal for Editing a Reply
function EditReplyModal({ isOpen, onClose, onSave, postId, reply, isSubmitting }) {
    const [content, setContent] = useState('');

    useEffect(() => {
        if (reply) {
            setContent(reply.content || '');
        }
    }, [reply]);

    if (!isOpen || !reply) return null;

    const handleSubmit = (e) => {
        e.preventDefault();
        if (!content.trim()) return;
        onSave(postId, reply.id, content.trim());
    };

    return (
        <div className="communication-modal-overlay" onClick={onClose}>
            <div className="communication-modal-card" onClick={(e) => e.stopPropagation()}>
                <div className="communication-modal-header">
                    <h3 className="communication-modal-title">Edit Reply</h3>
                    <button type="button" className="communication-modal-close" onClick={onClose}>&times;</button>
                </div>
                <form onSubmit={handleSubmit}>
                    <div className="form-group">
                        <label className="form-label">Reply Content *</label>
                        <textarea
                            className="form-textarea"
                            rows={3}
                            value={content}
                            onChange={(e) => setContent(e.target.value)}
                            required
                            autoFocus
                        />
                    </div>
                    <div className="modal-btn-row">
                        <button type="button" className="btn-modal-cancel" onClick={onClose}>
                            Cancel
                        </button>
                        <button type="submit" className="btn-modal-submit" disabled={isSubmitting}>
                            {isSubmitting ? 'Saving...' : 'Save Changes'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

// Modal for Creating a New Discussion Post
function CreatePostModal({ isOpen, onClose, onSubmit, onError, projectTitle, isSubmitting }) {
    const [title, setTitle] = useState('');
    const [content, setContent] = useState('');
    const [postImages, setPostImages] = useState([]);
    const postImageInputRef = useRef(null);
    const postImagesRef = useRef([]);

    useEffect(() => {
        postImagesRef.current = postImages;
    }, [postImages]);

    useEffect(() => {
        if (isOpen) {
            setTitle('');
            setContent('');
            setPostImages((prev) => {
                prev.forEach((img) => {
                    if (img.url) URL.revokeObjectURL(img.url);
                });
                return [];
            });
        }
    }, [isOpen]);

    useEffect(() => {
        return () => {
            postImagesRef.current.forEach((img) => {
                if (img.url) URL.revokeObjectURL(img.url);
            });
        };
    }, []);

    if (!isOpen) return null;

    const handlePostImagesSelect = (e) => {
        addValidatedImageFiles(e.target.files, setPostImages, postImages.length, onError);
        e.target.value = '';
    };

    const handlePostPaste = (e) => {
        const pastedFiles = extractClipboardImageFiles(e.clipboardData);
        if (pastedFiles.length === 0) return;
        e.preventDefault();
        if (isSubmitting) return;
        addValidatedImageFiles(pastedFiles, setPostImages, postImages.length, onError);
    };

    const handleRemovePostImage = (imageId) => {
        setPostImages((prev) => {
            const target = prev.find((img) => img.id === imageId);
            if (target?.url) {
                URL.revokeObjectURL(target.url);
            }
            return prev.filter((img) => img.id !== imageId);
        });
    };

    const handleSubmit = (e) => {
        e.preventDefault();
        if (!title.trim() || !content.trim()) return;
        onSubmit(
            title.trim(),
            content.trim(),
            postImages.map((img) => img.file).filter(Boolean)
        );
    };

    return (
        <div className="communication-modal-overlay" onClick={onClose}>
            <div className="communication-modal-card" onClick={(e) => e.stopPropagation()} onPaste={handlePostPaste}>
                <div className="communication-modal-header">
                    <h3 className="communication-modal-title">Create New Post</h3>
                    <button type="button" className="communication-modal-close" onClick={onClose}>&times;</button>
                </div>
                <div className="communication-modal-subtitle">
                    Posting to: <strong>{projectTitle}</strong>
                </div>
                <form onSubmit={handleSubmit}>
                    <div className="form-group">
                        <label className="form-label">Post Title *</label>
                        <input
                            type="text"
                            className="form-input"
                            placeholder="Enter post title..."
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                            required
                            autoFocus
                        />
                    </div>
                    <div className="form-group">
                        <label className="form-label">Post Content *</label>
                        <textarea
                            className="form-textarea"
                            placeholder="What would you like to discuss with the team?"
                            rows={4}
                            value={content}
                            onChange={(e) => setContent(e.target.value)}
                            required
                        />
                    </div>
                    <div className="form-group">
                        <label className="form-label">Images</label>
                        <div className="post-images-bar">
                            <button
                                type="button"
                                className="reply-add-btn"
                                title={postImages.length >= 4 ? 'Maximum 4 images reached' : 'Add images'}
                                aria-label="Add images"
                                disabled={isSubmitting || postImages.length >= 4}
                                onClick={() => postImageInputRef.current?.click()}
                            >
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                                    <line x1="12" y1="5" x2="12" y2="19" />
                                    <line x1="5" y1="12" x2="19" y2="12" />
                                </svg>
                            </button>

                            <input
                                ref={postImageInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                multiple
                                style={{ display: 'none' }}
                                onChange={handlePostImagesSelect}
                            />

                            {postImages.length > 0 && (
                                <div className="reply-images-preview-list">
                                    {postImages.map((img) => (
                                        <button
                                            key={img.id}
                                            type="button"
                                            className="reply-image-preview-item post-image-preview-item"
                                            onClick={() => handleRemovePostImage(img.id)}
                                            title={`Remove ${img.name || 'image'}`}
                                            aria-label={`Remove ${img.name || 'image'}`}
                                        >
                                            <img
                                                src={img.url || PLACEHOLDER_IMAGE_URL}
                                                alt={img.name || 'Post upload preview'}
                                                onError={(e) => {
                                                    e.currentTarget.onerror = null;
                                                    e.currentTarget.src = PLACEHOLDER_IMAGE_URL;
                                                }}
                                            />
                                            <span className="reply-image-remove-overlay" aria-hidden="true">
                                                &times;
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                    <div className="modal-btn-row">
                        <button type="button" className="btn-modal-cancel" onClick={onClose}>
                            Cancel
                        </button>
                        <button type="submit" className="btn-modal-submit" disabled={isSubmitting}>
                            {isSubmitting ? 'Publishing...' : 'Publish Post'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

// Single Post Card Component with Dynamic Profile Links & "..." Options Menu
function PostCard({
    post,
    formatPostItem,
    onAddReply,
    onImageClick,
    onError,
    currentUser,
    usersMap,
    projectTitle,
    projectId,
    onOpenInfo,
    onOpenEditPost,
    onOpenEditReply,
    onDelete,
    onReport
}) {
    const [replyText, setReplyText] = useState('');
    const [showAllReplies, setShowAllReplies] = useState(false);
    const [submittingReply, setSubmittingReply] = useState(false);
    const [replyImages, setReplyImages] = useState([]);
    const [isAddMenuOpen, setIsAddMenuOpen] = useState(false);
    const addMenuRef = useRef(null);
    const imageInputRef = useRef(null);
    const replyImagesRef = useRef([]);
    const repliesListRef = useRef(null);
    const triggerReplyRef = useRef(null);
    const prevShowAllRef = useRef(false);
    const prevLayoutMetricsRef = useRef({ firstId: null, lastId: null, count: 0, loadingMore: false });
    const scrollSnapshotRef = useRef({ scrollHeight: 0, scrollTop: 0, clientHeight: 0, wasAtBottom: true });

    const normalizedPostId = post?.id !== undefined && post?.id !== null ? String(post.id) : '';
    const isRealPostId = Boolean(normalizedPostId && !post?._optimistic);

    const {
        data: repliesData,
        isLoading: loadingReplies,
        isFetchingNextPage: loadingMoreReplies,
        hasNextPage: hasMoreRepliesFromServer,
        fetchNextPage: fetchMoreReplies
    } = useInfiniteQuery({
        queryKey: ['postReplies', normalizedPostId],
        initialPageParam: null,
        enabled: isRealPostId,
        queryFn: async ({ pageParam }) => {
            const params = new URLSearchParams();
            params.set('reply', normalizedPostId);
            params.set('limit', '10');
            if (pageParam !== null && pageParam !== undefined) {
                params.set('cursor', String(pageParam));
            }
            const qs = params.toString();

            let res;
            try {
                res = await request.get(`/api/posts?${qs}`);
            } catch (err) {
                res = await request.get(`/api/post?${qs}`);
            }

            const parsed = parsePagedPostsResponse(res, 10);
            return {
                replies: parsed.items.map((item) => formatPostItem(item)),
                nextCursor: parsed.nextCursor,
                hasMore: parsed.hasMore,
                totalCount: parsed.totalCount
            };
        },
        getNextPageParam: (lastPage) => (
            lastPage?.hasMore && lastPage?.nextCursor !== null && lastPage?.nextCursor !== undefined
                ? lastPage.nextCursor
                : undefined
        )
    });

    useEffect(() => {
        replyImagesRef.current = replyImages;
    }, [replyImages]);

    useEffect(() => {
        return () => {
            replyImagesRef.current.forEach((img) => {
                if (img.url) URL.revokeObjectURL(img.url);
            });
        };
    }, []);

    useEffect(() => {
        if (!isAddMenuOpen) return;
        const handleOutsideClick = (e) => {
            if (addMenuRef.current && !addMenuRef.current.contains(e.target)) {
                setIsAddMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleOutsideClick);
        return () => document.removeEventListener('mousedown', handleOutsideClick);
    }, [isAddMenuOpen]);

    const handleReplyImagesSelect = (e) => {
        const added = addValidatedImageFiles(e.target.files, setReplyImages, replyImages.length, onError);
        e.target.value = '';
        if (added) {
            setIsAddMenuOpen(false);
        }
    };

    const handleReplyPaste = (e) => {
        const pastedFiles = extractClipboardImageFiles(e.clipboardData);
        if (pastedFiles.length === 0) return;
        e.preventDefault();
        if (submittingReply) return;
        addValidatedImageFiles(pastedFiles, setReplyImages, replyImages.length, onError);
    };

    const handleRemoveReplyImage = (imageId) => {
        setReplyImages((prev) => {
            const target = prev.find((img) => img.id === imageId);
            if (target?.url) {
                URL.revokeObjectURL(target.url);
            }
            return prev.filter((img) => img.id !== imageId);
        });
    };

    const replies = useMemo(() => {
        const pages = repliesData?.pages;
        if (Array.isArray(pages) && pages.length > 0) {
            const flat = pages.flatMap((page) => page?.replies || []);
            const seen = new Set();
            const unique = [];
            for (const r of flat) {
                const key = String(r.id);
                if (!seen.has(key)) {
                    seen.add(key);
                    unique.push(r);
                }
            }
            return sortRepliesChronological(unique);
        }
        return sortRepliesChronological(Array.isArray(post.replies) ? post.replies : []);
    }, [repliesData, post.replies]);

    const serverTotalCount = repliesData?.pages?.[0]?.totalCount ?? post.replyCount ?? null;
    const totalRepliesCount = typeof serverTotalCount === 'number'
        ? Math.max(serverTotalCount, replies.length)
        : replies.length;

    // Collapsed mode always shows only the 2 newest replies (highest IDs at the bottom)
    const collapsedReplies = useMemo(() => replies.slice(-2), [replies]);
    const visibleReplies = showAllReplies ? replies : collapsedReplies;
    const hasMoreReplies = replies.length > 2 || Boolean(hasMoreRepliesFromServer);

    // Since newest batch is at the bottom and older batches prepend above when scrolling up,
    // the 7th newest reply of the oldest loaded batch sits at (oldestBatchCount - 7) from the top.
    const lastFetchedPage = repliesData?.pages?.[repliesData.pages.length - 1];
    const oldestBatchCount = Array.isArray(lastFetchedPage?.replies) && lastFetchedPage.replies.length > 0
        ? lastFetchedPage.replies.length
        : visibleReplies.length;
    const triggerIndex = showAllReplies && visibleReplies.length > 0
        ? Math.min(visibleReplies.length - 1, Math.max(0, oldestBatchCount - 7))
        : -1;

    const handleRepliesScroll = useCallback(() => {
        const el = repliesListRef.current;
        if (!el || !showAllReplies) return;
        const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        scrollSnapshotRef.current = {
            scrollHeight: el.scrollHeight,
            scrollTop: el.scrollTop,
            clientHeight: el.clientHeight,
            wasAtBottom: distanceFromBottom <= 24
        };
    }, [showAllReplies]);

    // Start scrollbar at bottom when expanding, and preserve scroll position when older batches prepend at top
    useLayoutEffect(() => {
        const el = repliesListRef.current;
        const justExpanded = showAllReplies && !prevShowAllRef.current;
        prevShowAllRef.current = showAllReplies;

        if (!showAllReplies || !el) {
            prevLayoutMetricsRef.current = {
                firstId: visibleReplies[0]?.id ?? null,
                lastId: visibleReplies[visibleReplies.length - 1]?.id ?? null,
                count: visibleReplies.length,
                loadingMore: loadingMoreReplies
            };
            return;
        }

        const firstId = visibleReplies[0]?.id ?? null;
        const lastId = visibleReplies[visibleReplies.length - 1]?.id ?? null;
        const prev = prevLayoutMetricsRef.current;
        const snap = scrollSnapshotRef.current;

        if (justExpanded) {
            el.scrollTop = el.scrollHeight;
        } else {
            const prependedOlder = firstId !== prev.firstId && visibleReplies.length > prev.count;
            const appendedNewer = lastId !== prev.lastId && visibleReplies.length > prev.count;
            const loaderChanged = loadingMoreReplies !== prev.loadingMore;

            if (prependedOlder || loaderChanged) {
                const delta = el.scrollHeight - snap.scrollHeight;
                if (snap.wasAtBottom) {
                    el.scrollTop = el.scrollHeight;
                } else if (delta !== 0) {
                    el.scrollTop = Math.max(0, snap.scrollTop + delta);
                }
            } else if (appendedNewer && snap.wasAtBottom) {
                el.scrollTop = el.scrollHeight;
            }
        }

        const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        scrollSnapshotRef.current = {
            scrollHeight: el.scrollHeight,
            scrollTop: el.scrollTop,
            clientHeight: el.clientHeight,
            wasAtBottom: distanceFromBottom <= 24
        };
        prevLayoutMetricsRef.current = {
            firstId,
            lastId,
            count: visibleReplies.length,
            loadingMore: loadingMoreReplies
        };
    }, [showAllReplies, visibleReplies, loadingMoreReplies]);

    useEffect(() => {
        const targetEl = triggerReplyRef.current;
        const rootEl = repliesListRef.current;
        if (
            !showAllReplies ||
            !targetEl ||
            !hasMoreRepliesFromServer ||
            loadingMoreReplies ||
            loadingReplies ||
            typeof IntersectionObserver === 'undefined'
        ) {
            return undefined;
        }

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    fetchMoreReplies();
                }
            },
            { root: rootEl || null, threshold: 0.1 }
        );

        observer.observe(targetEl);
        return () => observer.disconnect();
    }, [showAllReplies, visibleReplies.length, triggerIndex, hasMoreRepliesFromServer, loadingMoreReplies, loadingReplies, fetchMoreReplies]);

    // Priority: post.replyCount (from top-level post payload) > serverTotalCount (from paginated response) > loaded count
    const displayTotal = post.replyCount ?? (typeof serverTotalCount === 'number' ? totalRepliesCount : null);

    const repliesCountLabel = typeof displayTotal === 'number'
        ? `${displayTotal} ${displayTotal === 1 ? 'reply' : 'replies'}`
        : (hasMoreRepliesFromServer
            ? `${replies.length}+ replies`
            : `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`);

    const toggleRepliesLabel = showAllReplies
        ? 'Show newest 2 only'
        : (typeof displayTotal === 'number'
            ? `View all ${displayTotal} replies`
            : (hasMoreRepliesFromServer
                ? `View all ${replies.length}+ replies`
                : `View all ${replies.length} replies`));

    const handleReplySubmit = async (e) => {
        e.preventDefault();
        if (!replyText.trim() || submittingReply) return;
        setSubmittingReply(true);
        try {
            const filesToUpload = replyImages.map((img) => img.file).filter(Boolean);
            const ok = await onAddReply(post.id, replyText.trim(), filesToUpload);
            if (ok) {
                setReplyText('');
                setReplyImages((prev) => {
                    prev.forEach((img) => {
                        if (img.url) URL.revokeObjectURL(img.url);
                    });
                    return [];
                });
            }
        } finally {
            setSubmittingReply(false);
        }
    };

    // Check if current user holds ADMIN or GOD privileges
    const normalizedRole = String(currentUser?.role || currentUser?.userRole || '').toUpperCase();
    const isAdminOrGod = normalizedRole.includes('ADMIN') || normalizedRole.includes('GOD');

    // Resolve exact author profile (id, fullname, username)
    const authorProfile = resolveAuthorProfile(post.authorId, post.authorHandle, post.author, usersMap);
    const postAuthorId = authorProfile.id;
    const postFullName = authorProfile.fullname;
    const postHandle = authorProfile.username;

    const isPostAuthor = Boolean(
        (currentUser?.id && currentUser.id !== '?' && String(currentUser.id) === String(postAuthorId)) ||
        (currentUser?.username && currentUser.username !== '?' && (
            currentUser.username.toLowerCase() === String(postHandle || '').toLowerCase() ||
            currentUser.username.toLowerCase() === String(post.authorHandle || '').toLowerCase() ||
            currentUser.username.toLowerCase() === String(post.author || '').toLowerCase()
        ))
    );

    const canDeletePost = isPostAuthor || isAdminOrGod;

    return (
        <div className="post-card-item">
            {/* Post Header & Author */}
            <div className="post-header-row">
                <div className="post-header-left">
                    <Link to={`/profile/${postAuthorId}`} className="author-avatar-link" title={`View profile of ${postFullName} (ID: ${postAuthorId})`}>
                        <img
                            src={
                                resolveUserAvatar(post.avatar) !== DEFAULT_AVATAR_URL
                                    ? resolveUserAvatar(post.avatar)
                                    : (usersMap[postAuthorId]?.image || usersMap[(postHandle || '').toLowerCase().trim()]?.image || DEFAULT_AVATAR_URL)
                            }
                            alt={postFullName}
                            className="post-author-avatar"
                            onError={(e) => {
                                e.target.onerror = null;
                                e.target.src = DEFAULT_AVATAR_URL;
                            }}
                        />
                    </Link>
                    <div className="post-author-info">
                        <Link to={`/profile/${postAuthorId}`} className="author-name-link" title={`View profile of ${postFullName} (ID: ${postAuthorId})`}>
                            <span className="post-author-name">{postFullName}</span>
                        </Link>
                        <Link to={`/profile/${postAuthorId}`} className="author-handle-link" title={`View profile of @${postHandle} (ID: ${postAuthorId})`}>
                            <span className="post-author-handle">@{postHandle}</span>
                        </Link>
                        {post.timestamp && <span className="post-time-tag">• {post.timestamp}</span>}
                    </div>
                </div>

                {/* Three dots options menu on top right of post */}
                <MessageOptionsMenu
                    isAuthor={isPostAuthor}
                    canDelete={canDeletePost}
                    onOpenInfo={() => onOpenInfo({
                        type: 'post',
                        fullname: postFullName,
                        username: postHandle,
                        project: projectTitle,
                        timestamp: post.timestamp
                    })}
                    onEdit={() => onOpenEditPost(post)}
                    onDelete={() => onDelete && onDelete(post.id, 'post')}
                    onReport={() => onReport({
                        type: 'post',
                        id: post.id,
                        username: postHandle,
                        fullname: postFullName,
                        project: projectTitle,
                        projectId: projectId,
                        content: post.title ? `${post.title}: ${post.content}` : post.content
                    })}
                />
            </div>

            {/* Post Title & Body */}
            <h3 className="post-title-text">{post.title}</h3>
            <p className="post-content-text">{post.content}</p>

            {/* Post Images */}
            <PostImagesGrid
                images={post.images}
                keyPrefix={post.id}
                onImageClick={onImageClick}
            />

            {/* Replies Section */}
            <div className={`post-replies-container${showAllReplies ? ' expanded' : ''}`}>
                {replies.length > 0 && (
                    <div className="post-replies-meta-row">
                        <span className="post-replies-count">{repliesCountLabel}</span>
                        {hasMoreReplies && (
                            <button
                                type="button"
                                className="btn-toggle-replies"
                                onClick={() => setShowAllReplies(prev => !prev)}
                            >
                                {toggleRepliesLabel}
                            </button>
                        )}
                    </div>
                )}

                {/* Visible Replies List */}
                {(showAllReplies || visibleReplies.length > 0) && (
                    <div
                        className="post-replies-list"
                        ref={repliesListRef}
                        onScroll={handleRepliesScroll}
                    >
                        {showAllReplies && loadingMoreReplies && (
                            <div className="replies-loading-more">Loading older replies...</div>
                        )}
                        {visibleReplies.map((reply, idx) => {
                            // Resolve exact reply author profile (id, fullname, username)
                            const replyProfile = resolveAuthorProfile(reply.authorId, reply.authorHandle, reply.author, usersMap);
                            const replyAuthorId = replyProfile.id;
                            const replyFullName = replyProfile.fullname;
                            const replyHandle = replyProfile.username;

                            const isReplyAuthor = Boolean(
                                (currentUser?.id && currentUser.id !== '?' && String(currentUser.id) === String(replyAuthorId)) ||
                                (currentUser?.username && currentUser.username !== '?' && (
                                    currentUser.username.toLowerCase() === String(replyHandle || '').toLowerCase() ||
                                    currentUser.username.toLowerCase() === String(reply.authorHandle || '').toLowerCase() ||
                                    currentUser.username.toLowerCase() === String(reply.author || '').toLowerCase()
                                ))
                            );

                            const canDeleteReply = isReplyAuthor || isAdminOrGod;

                            return (
                                <div
                                    key={reply.id}
                                    className="reply-item-row"
                                    ref={idx === triggerIndex ? triggerReplyRef : undefined}
                                >
                                    <Link to={`/profile/${replyAuthorId}`} className="author-avatar-link" title={`View profile of ${replyFullName} (ID: ${replyAuthorId})`}>
                                        <img
                                            src={
                                                resolveUserAvatar(reply.avatar) !== DEFAULT_AVATAR_URL
                                                    ? resolveUserAvatar(reply.avatar)
                                                    : (usersMap[replyAuthorId]?.image || usersMap[(replyHandle || '').toLowerCase().trim()]?.image || DEFAULT_AVATAR_URL)
                                            }
                                            alt={replyFullName}
                                            className="reply-author-avatar"
                                            onError={(e) => {
                                                e.target.onerror = null;
                                                e.target.src = DEFAULT_AVATAR_URL;
                                            }}
                                        />
                                    </Link>
                                    <div className="reply-content-box">
                                        <div className="reply-author-row">
                                            <div className="reply-author-left">
                                                <Link to={`/profile/${replyAuthorId}`} className="author-name-link" title={`View profile of ${replyFullName} (ID: ${replyAuthorId})`}>
                                                    <span className="reply-author-name">{replyFullName}</span>
                                                </Link>
                                                <Link to={`/profile/${replyAuthorId}`} className="author-handle-link" title={`View profile of @${replyHandle} (ID: ${replyAuthorId})`}>
                                                    <span className="reply-author-handle">@{replyHandle}</span>
                                                </Link>
                                                {reply.timestamp && <span className="reply-time-tag">• {reply.timestamp}</span>}
                                            </div>

                                            {/* Three dots options menu on top right of reply */}
                                            <MessageOptionsMenu
                                                isAuthor={isReplyAuthor}
                                                canDelete={canDeleteReply}
                                                onOpenInfo={() => onOpenInfo({
                                                    type: 'reply',
                                                    fullname: replyFullName,
                                                    username: replyHandle,
                                                    project: projectTitle,
                                                    timestamp: reply.timestamp
                                                })}
                                                onEdit={() => onOpenEditReply(post.id, reply)}
                                                onDelete={() => onDelete && onDelete(reply.id, 'reply', post.id)}
                                                onReport={() => onReport({
                                                    type: 'reply',
                                                    id: reply.id,
                                                    username: replyHandle,
                                                    fullname: replyFullName,
                                                    project: projectTitle,
                                                    projectId: projectId,
                                                    content: reply.content
                                                })}
                                            />
                                        </div>
                                        {reply.content && (
                                            <div className="reply-text-body">{reply.content}</div>
                                        )}
                                        <PostImagesGrid
                                            images={reply.images}
                                            keyPrefix={reply.id}
                                            className="reply-images-grid"
                                            onImageClick={onImageClick}
                                        />
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}

                {/* Reply Input Form */}
                <form className="reply-input-row" onSubmit={handleReplySubmit} onPaste={handleReplyPaste}>
                    <div className="reply-add-wrapper" ref={addMenuRef}>
                        <button
                            type="button"
                            className="reply-add-btn"
                            title="Add attachments"
                            aria-label="Add attachments"
                            onClick={() => setIsAddMenuOpen((prev) => !prev)}
                            disabled={submittingReply}
                        >
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                                <line x1="12" y1="5" x2="12" y2="19" />
                                <line x1="5" y1="12" x2="19" y2="12" />
                            </svg>
                        </button>

                        {isAddMenuOpen && (
                            <div className="reply-add-popup" role="menu">
                                <button
                                    type="button"
                                    className={`reply-add-popup-item${replyImages.length >= 4 ? ' disabled' : ''}`}
                                    disabled={replyImages.length >= 4}
                                    onClick={() => {
                                        if (replyImages.length >= 4) return;
                                        imageInputRef.current?.click();
                                    }}
                                >
                                    Add Images
                                </button>
                            </div>
                        )}

                        <input
                            ref={imageInputRef}
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            multiple
                            style={{ display: 'none' }}
                            onChange={handleReplyImagesSelect}
                        />
                    </div>

                    <input
                        type="text"
                        className="reply-text-input"
                        placeholder="Reply"
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        disabled={submittingReply}
                    />

                    {replyImages.length > 0 && (
                        <div className="reply-images-preview-list">
                            {replyImages.map((img) => (
                                <button
                                    key={img.id}
                                    type="button"
                                    className="reply-image-preview-item"
                                    onClick={() => handleRemoveReplyImage(img.id)}
                                    title={`Remove ${img.name || 'image'}`}
                                    aria-label={`Remove ${img.name || 'image'}`}
                                >
                                    <img
                                        src={img.url || PLACEHOLDER_IMAGE_URL}
                                        alt={img.name || 'Reply upload preview'}
                                        onError={(e) => {
                                            e.currentTarget.onerror = null;
                                            e.currentTarget.src = PLACEHOLDER_IMAGE_URL;
                                        }}
                                    />
                                    <span className="reply-image-remove-overlay" aria-hidden="true">
                                        &times;
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}

                    <button
                        type="submit"
                        className="reply-submit-btn"
                        title="Send reply"
                        disabled={!replyText.trim() || submittingReply}
                    >
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="9 10 4 15 9 20" />
                            <path d="M20 4v7a4 4 0 0 1-4 4H4" />
                        </svg>
                    </button>
                </form>
            </div>
        </div>
    );
}

function CommunicationContent() {
    const client = useQueryClient();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const { currentUser } = useCurrentUser();

    // Fetch all users to dynamically map usernames/fullnames -> user IDs
    const { data: allUsers = [] } = useQuery({
        queryKey: ['commAllUsers'],
        queryFn: async () => {
            try {
                const allUsersRes = await request.get('/api/users');
                return Array.isArray(allUsersRes) ? allUsersRes : (allUsersRes?.data && Array.isArray(allUsersRes.data) ? allUsersRes.data : []);
            } catch (uErr) {
                return [];
            }
        },
        staleTime: 1000 * 60 * 5
    });

    const usersMap = useMemo(() => {
        const map = {
            'kdt': '1',
            'vcerianman': '2',
            'ngolodo': '3',
            'ngo lo do': '3',
            'khanig': '4',
            'khang nig': '4',
            'admin': '1'
        };
        allUsers.forEach(u => {
            const rawId = u.id ?? u.ID ?? u.Id ?? u._id ?? u.userId ?? u.UserId ?? u.user_id;
            const uid = rawId !== undefined && rawId !== null ? String(rawId).trim() : '';
            const uname = u.username || u.userName || u.Username || '';
            const fname = u.fullname || u.full_name || u.fullName || u.name || uname || 'User';
            const profile = { id: uid, username: uname, fullname: fname, image: resolveUserAvatar(u) };

            if (uid && uid !== '' && uid !== 'undefined' && uid !== 'null') {
                map[uid] = profile;
                const unames = [u.username, u.userName, u.Username, u.handle, u.author];
                unames.forEach(un => {
                    if (un && typeof un === 'string') {
                        map[un.toLowerCase().trim()] = profile;
                    }
                });
                const fnames = [u.fullname, u.full_name, u.fullName, u.name, u.Name];
                fnames.forEach(fn => {
                    if (fn && typeof fn === 'string') {
                        map[fn.toLowerCase().trim()] = profile;
                    }
                });
            }
        });
        return map;
    }, [allUsers]);

    const usersMapRef = useRef(usersMap);
    usersMapRef.current = usersMap;

    // Resolve project ID from URL (?project=3) or default to 'global'
    const urlProjectParam = searchParams.get('project') ?? searchParams.get('projectId');
    const resolvedUrlProjectId = urlProjectParam && urlProjectParam.trim() !== ''
        ? urlProjectParam.trim()
        : 'global';

    const [activeProjectId, setActiveProjectId] = useState(resolvedUrlProjectId);

    // Sync activeProjectId whenever the URL query param changes (e.g. clicking a notification link)
    useEffect(() => {
        setActiveProjectId(resolvedUrlProjectId);
    }, [resolvedUrlProjectId]);

    // Fetch involved projects
    const {
        data: projects = [],
        isLoading: loadingProjects,
        isFetching: fetchingProjects,
        isError: projectsError,
        refetch: refetchProjects
    } = useQuery({
        queryKey: ['commUserProjects', currentUser.id, currentUser.username],
        queryFn: async () => {
            let userProjectIds = [];
            const userId = currentUser.id;
            const uname = currentUser.username;
            const authProjects = currentUser.projects || [];

            if (userId && userId !== '?') {
                try {
                    const userRes = await request.get(`/api/users/${userId}`);
                    const userData = userRes?.data || userRes;
                    if (userData && Array.isArray(userData.projects)) {
                        userProjectIds = userData.projects.map(p => String(typeof p === 'object' && p !== null ? (p.id || p.projectId) : p));
                    }
                } catch (uErr) {
                    console.error(`Failed to fetch /api/users/${userId}:`, uErr);
                }
            }

            if (userProjectIds.length === 0 && authProjects.length > 0) {
                userProjectIds = authProjects.map(p => String(typeof p === 'object' && p !== null ? (p.id || p.projectId) : p));
            }

            let involvedProjects = [];
            let hadFetchError = false;

            try {
                const projData = await request.get('/api/projects');
                const pList = Array.isArray(projData) ? projData : (projData?.data && Array.isArray(projData.data) ? projData.data : null);
                if (pList && pList.length > 0) {
                    involvedProjects = pList.filter(p => {
                        const pId = String(p.id || p._id || '');
                        const isAssigned = userProjectIds.includes(pId);
                        const isOwner = (p.owner && uname && String(p.owner).toLowerCase() === uname.toLowerCase()) ||
                            (p.createdBy && uname && String(p.createdBy).toLowerCase() === uname.toLowerCase());
                        const isMember = Array.isArray(p.users) && p.users.some(u => {
                            const uId = String(typeof u === 'object' ? (u.id || u._id || '') : u);
                            const uName = String(typeof u === 'object' ? (u.username || '') : u).toLowerCase();
                            return (userId !== '?' && uId === userId) || (uname !== '?' && uName === uname.toLowerCase());
                        });
                        return isAssigned || isOwner || isMember;
                    }).map(p => ({
                        id: String(p.id || p._id),
                        title: p.title || p.name || `Project ${p.id}`,
                        desc: p.description || p.desc || 'Project collaboration and task management',
                        owner: p.owner || p.createdBy || p.ownerName || 'KDT',
                        status: (p.status || 'ACTIVE').toUpperCase(),
                        users: Array.isArray(p.users) ? p.users : []
                    }));
                }
            } catch (pErr) {
                hadFetchError = true;
            }

            if (involvedProjects.length === 0 && userProjectIds.length > 0) {
                const projectPromises = userProjectIds.map(async (projId) => {
                    try {
                        const projRes = await request.get(`/api/projects/${projId}`);
                        const p = projRes?.data || projRes;
                        if (p) {
                            return {
                                id: String(p.id || projId),
                                title: p.title || p.name || `Project ${projId}`,
                                desc: p.description || p.desc || '',
                                owner: p.owner || p.createdBy || 'KDT',
                                status: (p.status || 'ACTIVE').toUpperCase(),
                                users: Array.isArray(p.users) ? p.users : []
                            };
                        }
                    } catch (err) {
                        return {
                            id: String(projId),
                            title: `Project ${projId}`,
                            desc: '',
                            owner: 'KDT',
                            status: 'ACTIVE',
                            users: []
                        };
                    }
                    return null;
                });
                const resList = await Promise.all(projectPromises);
                involvedProjects = resList.filter(Boolean);
            }

            if (involvedProjects.length === 0 && hadFetchError) {
                throw new Error('Failed to fetch projects');
            }

            return involvedProjects;
        }
    });

    // Helper to format backend post/reply item with author profile link ID
    const formatPostItem = useCallback((item) => {
        const uName = item.author || item.username || item.authorName || item.user?.username || item.user?.fullname || item.createdBy || 'User';
        const handle = item.username || item.authorHandle || item.author || item.user?.username || 'User';
        const rawAuthorId = item.userId ?? item.user_id ?? item.authorId ?? item.author_id ?? item.UserId ?? item.AuthorId ?? item.user?.id ?? item.user?._id;
        const authorId = resolveAuthorUserId(rawAuthorId, handle, uName, usersMapRef.current);
        const authorProfile = usersMapRef.current[authorId] || usersMapRef.current[(handle || '').toLowerCase().trim()];
        const embeddedAvatar = resolveUserAvatar(item.user || item);
        const resolvedAvatar = embeddedAvatar !== DEFAULT_AVATAR_URL
            ? embeddedAvatar
            : (authorProfile?.image || DEFAULT_AVATAR_URL);

        const rawImages = item.images || item.imageUrls || item.image_urls || item.attachments || (item.imageUrl ? [item.imageUrl] : []);
        const images = normalizePostImages(rawImages, item.id || item._id || null);

        const rawReplyCount = item.replyCount ?? item.repliesCount ?? item.reply_count ?? item.replies_count ?? null;

        return {
            id: item.id || item._id,
            reply: item.reply ?? null,
            project_id: item.project_id ?? item.projectId ?? null,
            authorId: authorId,
            author: item.user?.fullname || item.fullname || uName,
            authorHandle: handle,
            avatar: resolvedAvatar,
            title: item.title || item.Title || '',
            content: item.description || item.Description || item.content || item.desc || '',
            images,
            created_at: item.created_at || item.createdAt || null,
            updated_at: item.updated_at || item.updatedAt || null,
            timestamp: formatTimestamp(item.createdAt || item.created_at || item.timestamp),
            replyCount: typeof rawReplyCount === 'number' && !Number.isNaN(rawReplyCount) ? rawReplyCount : null,
            replies: []
        };
    }, []);

    // Fetch active project detailed data
    const {
        data: activeProjectDetails,
        isLoading: loadingProjectDetails
    } = useQuery({
        queryKey: ['commActiveProjectDetails', activeProjectId],
        queryFn: async () => {
            if (!activeProjectId || activeProjectId === 'global') {
                return {
                    id: null,
                    isGlobal: true,
                    title: 'Global Discussion',
                    desc: 'For all users',
                    status: 'ACTIVE',
                    owner: 'All Users',
                    users: [
                        { id: '1', fullname: 'All Users', username: 'everyone', image: DEFAULT_AVATAR_URL, _isFallbackMock: true }
                    ]
                };
            }

            const initialProj = projects.find(p => String(p.id) === String(activeProjectId));
            let pData = initialProj;
            try {
                const res = await request.get(`/api/projects/${activeProjectId}`);
                const fullP = res?.data || res;
                if (fullP && (fullP.id || fullP.title || fullP.name)) {
                    pData = {
                        ...pData,
                        ...fullP,
                        id: String(fullP.id || activeProjectId),
                        title: fullP.title || fullP.name || pData?.title || `Project ${activeProjectId}`,
                        desc: fullP.description || fullP.desc || pData?.desc || '',
                        status: (fullP.status || pData?.status || 'ACTIVE').toUpperCase(),
                        owner: fullP.owner || fullP.createdBy || fullP.ownerName || pData?.owner || 'KDT'
                    };
                }
            } catch (err) {
                console.error(`Failed to fetch project details (/api/projects/${activeProjectId}):`, err);
            }

            let pUsers = [];
            try {
                const pUsersRes = await request.get(`/api/users?projectId=${activeProjectId}`);
                const uList = Array.isArray(pUsersRes) ? pUsersRes : (pUsersRes && Array.isArray(pUsersRes.data) ? pUsersRes.data : []);
                if (uList && uList.length > 0) {
                    pUsers = uList.map(u => ({
                        id: String(u.id || u._id || ''),
                        fullname: u.fullname || u.full_name || u.fullName || u.name || u.username || 'User',
                        username: u.username || '',
                        image: resolveUserAvatar(u)
                    }));
                }
            } catch (uErr) {
                console.error(`Failed to fetch project users (/api/users?projectId=${activeProjectId}):`, uErr);
            }

            if (pUsers.length === 0 && Array.isArray(pData?.users) && pData.users.length > 0) {
                pUsers = pData.users.map(u => (typeof u === 'object' && u !== null ? { ...u, image: resolveUserAvatar(u) } : {
                    id: String(u),
                    fullname: String(u),
                    username: String(u),
                    image: DEFAULT_AVATAR_URL
                }));
            } else if (pUsers.length === 0 && pData?.owner) {
                pUsers = [{
                    id: '1',
                    fullname: pData.owner,
                    username: pData.owner,
                    image: DEFAULT_AVATAR_URL
                }];
            } else if (pUsers.length === 0 && pData) {
                pUsers = [
                    { id: '1', fullname: 'vcerianman', username: 'vcerianman', image: DEFAULT_AVATAR_URL, _isFallbackMock: true },
                    { id: '2', fullname: 'Ngo Lo Do', username: 'NgoLoDo', image: DEFAULT_AVATAR_URL, _isFallbackMock: true },
                    { id: '3', fullname: 'KDT', username: 'KDT', image: DEFAULT_AVATAR_URL, _isFallbackMock: true },
                    { id: '4', fullname: 'Khang nig', username: 'khanig', image: DEFAULT_AVATAR_URL, _isFallbackMock: true }
                ];
            }

            return {
                id: String(activeProjectId),
                isGlobal: false,
                notFound: !pData && pUsers.length === 0,
                title: pData?.title || `Project ${activeProjectId}`,
                desc: pData?.desc || pData?.description || 'Project collaboration and team discussions',
                status: (pData?.status || 'ACTIVE').toUpperCase(),
                owner: pData?.owner || null,
                ownerId: pData?.ownerId ?? pData?.owner_id ?? null,
                createdBy: pData?.createdBy ?? null,
                users: pUsers
            };
        },
        enabled: Boolean(activeProjectId)
    });
    const isGlobalChat = activeProjectId === 'global';

    const { isCheckingAffiliation, isAffiliated } = useMemo(() => {
        if (isGlobalChat) {
            return { isCheckingAffiliation: false, isAffiliated: true };
        }

        const userIdStr = currentUser?.id && currentUser.id !== '?' ? String(currentUser.id).trim() : '';
        const usernameLower = currentUser?.username && currentUser.username !== '?'
            ? String(currentUser.username).trim().toLowerCase()
            : '';
        const isUserLoaded = Boolean(userIdStr || usernameLower);

        if (!isUserLoaded || (loadingProjects && projects.length === 0) || loadingProjectDetails) {
            return { isCheckingAffiliation: true, isAffiliated: false };
        }

        const targetId = String(activeProjectId || '').trim();
        if (!targetId) {
            return { isCheckingAffiliation: false, isAffiliated: false };
        }

        // 1. Check user's involved projects list
        if (projects.some(p => String(p.id) === targetId)) {
            return { isCheckingAffiliation: false, isAffiliated: true };
        }

        // 2. Check currentUser.projects
        const inAuthProjects = Array.isArray(currentUser?.projects) && currentUser.projects.some(p => {
            const pId = String(typeof p === 'object' && p !== null ? (p.id ?? p.projectId ?? p._id ?? '') : p).trim();
            return pId === targetId;
        });
        if (inAuthProjects) {
            return { isCheckingAffiliation: false, isAffiliated: true };
        }

        // 3. Check project owner, creator, or member list
        if (activeProjectDetails && !activeProjectDetails.notFound) {
            const ownerIdStr = activeProjectDetails.ownerId !== null && activeProjectDetails.ownerId !== undefined
                ? String(activeProjectDetails.ownerId).trim()
                : '';
            const ownerNameLower = activeProjectDetails.owner
                ? String(activeProjectDetails.owner).trim().toLowerCase()
                : '';
            const createdByLower = activeProjectDetails.createdBy
                ? String(activeProjectDetails.createdBy).trim().toLowerCase()
                : '';

            const isOwnerMatch =
                (userIdStr && ownerIdStr && userIdStr === ownerIdStr) ||
                (usernameLower && ownerNameLower && usernameLower === ownerNameLower) ||
                (usernameLower && createdByLower && usernameLower === createdByLower);

            if (isOwnerMatch) {
                return { isCheckingAffiliation: false, isAffiliated: true };
            }

            const isMemberMatch = Array.isArray(activeProjectDetails.users) && activeProjectDetails.users.some(u => {
                if (!u || u._isFallbackMock) return false;
                const memberId = String(typeof u === 'object' ? (u.id ?? u._id ?? u.userId ?? '') : u).trim();
                const memberUsername = String(typeof u === 'object' ? (u.username ?? u.userName ?? '') : u).trim().toLowerCase();
                return (userIdStr && memberId === userIdStr) || (usernameLower && memberUsername === usernameLower);
            });

            if (isMemberMatch) {
                return { isCheckingAffiliation: false, isAffiliated: true };
            }
        }

        return { isCheckingAffiliation: false, isAffiliated: false };
    }, [isGlobalChat, currentUser, loadingProjects, projects, loadingProjectDetails, activeProjectId, activeProjectDetails]);

    // Fetch top-level posts for active project (replies are cursor-paginated per post)
    const {
        data: currentPosts,
        isLoading: loadingPosts,
        isFetching: fetchingPosts,
        isError: postsError,
        refetch: refetchPosts
    } = useQuery({
        queryKey: ['commPosts', activeProjectId],
        queryFn: async () => {
            if (!activeProjectId) return [];
            const isGlobal = activeProjectId === 'global';

            let data = null;
            if (isGlobal) {
                try {
                    data = await request.get('/api/posts?topLevelOnly=true');
                } catch (err1) {
                    data = await request.get('/api/post?topLevelOnly=true');
                }
            } else {
                const encodedId = encodeURIComponent(activeProjectId);
                try {
                    data = await request.get(`/api/posts?projectId=${encodedId}&topLevelOnly=true`);
                } catch (err1) {
                    try {
                        data = await request.get(`/api/post?projectId=${encodedId}&topLevelOnly=true`);
                    } catch (err2) {
                        try {
                            data = await request.get(`/api/posts?project_id=${encodedId}&topLevelOnly=true`);
                        } catch (err3) {
                            try {
                                data = await request.get('/api/posts?topLevelOnly=true');
                            } catch (err4) {
                                throw err4;
                            }
                        }
                    }
                }
            }

            const rawList = Array.isArray(data)
                ? data
                : (data?.items && Array.isArray(data.items)
                    ? data.items
                    : (data?.data && Array.isArray(data.data)
                        ? data.data
                        : (data?.posts || null)));

            if (!rawList || rawList.length === 0) {
                return [];
            }

            const projectItems = rawList.filter(item => {
                const pId = item.project_id ?? item.projectId ?? item.project ?? null;
                if (isGlobal) {
                    return pId === null || pId === undefined || pId === 'null' || pId === '' || pId === 0;
                }
                return String(pId) === String(activeProjectId);
            });

            const topLevelPosts = [];
            projectItems.forEach(item => {
                const rawParent = item.reply ?? item.reply_id ?? item.replyId ?? null;
                const isReply = rawParent !== null && rawParent !== undefined && rawParent !== 0 && rawParent !== '';
                if (!isReply) {
                    topLevelPosts.push(formatPostItem(item));
                }
            });

            return topLevelPosts;
        },
        enabled: Boolean(activeProjectId) && (isGlobalChat || isAffiliated)
    });

    // Real-time SSE Connection for Posts & Replies
    useEffect(() => {
        if (
            !activeProjectId ||
            (!isGlobalChat && !isAffiliated) ||
            typeof window === 'undefined' ||
            typeof window.EventSource === 'undefined'
        ) {
            return;
        }

        const jwtToken = localStorage.getItem('token') || '';
        const isGlobal = activeProjectId === 'global';
        const apiBase = (request?.defaults?.baseURL || 'https://kdttaskflow.onrender.com').replace(/\/+$/, '');

        // Build query string cleanly (avoid passing invalid "null" string to number-typed backend params)
        const params = [];
        if (!isGlobal && activeProjectId) {
            params.push(`projectId=${encodeURIComponent(activeProjectId)}`);
        }
        if (jwtToken) {
            params.push(`token=${encodeURIComponent(jwtToken)}`);
        }
        const streamUrl = `${apiBase}/api/posts/stream${params.length > 0 ? `?${params.join('&')}` : ''}`;

        let eventSource;
        try {
            eventSource = new EventSource(streamUrl, { withCredentials: true });
        } catch (err) {
            try {
                eventSource = new EventSource(streamUrl);
            } catch (fallbackErr) {
                console.error('Failed to initialize EventSource:', fallbackErr);
                return;
            }
        }

        const handlePostCreated = (rawPost) => {
            if (!rawPost) return;

            const rawParent = (
                (typeof rawPost.reply === 'object' && rawPost.reply !== null ? (rawPost.reply.id ?? rawPost.reply._id) : rawPost.reply) ??
                (typeof rawPost.reply_id === 'object' && rawPost.reply_id !== null ? (rawPost.reply_id.id ?? rawPost.reply_id._id) : rawPost.reply_id) ??
                rawPost.parentId ??
                rawPost.parent_id
            );
            const isReply = rawParent !== null && rawParent !== undefined && rawParent !== 0 && rawParent !== '';
            const parentId = isReply ? String(rawParent) : null;
            const formattedItem = {
                ...formatPostItem(rawPost),
                _receivedAt: Date.now()
            };

            if (isReply && parentId) {
                client.setQueryData(['postReplies', parentId], (oldData) =>
                    insertReplyIntoPages(oldData, formattedItem)
                );
                client.invalidateQueries({ queryKey: ['postReplies', parentId] });
                return;
            }

            client.setQueryData(['commPosts', activeProjectId], (old = []) => {
                if (!Array.isArray(old)) return old;

                const existsById = old.some(p => String(p.id) === String(formattedItem.id));
                if (existsById) {
                    return old.map(p =>
                        String(p.id) === String(formattedItem.id)
                            ? { ...p, ...formattedItem, _optimistic: false, replies: p.replies || [] }
                            : p
                    );
                }

                const optimisticPostIdx = old.findIndex(p =>
                    p._optimistic &&
                    String(p.title || '').trim() === String(formattedItem.title || '').trim() &&
                    String(p.content || '').trim() === String(formattedItem.content || '').trim()
                );
                if (optimisticPostIdx !== -1) {
                    const next = [...old];
                    next[optimisticPostIdx] = {
                        ...formattedItem,
                        replies: old[optimisticPostIdx].replies || []
                    };
                    return next;
                }

                return [{ ...formattedItem, replies: formattedItem.replies || [] }, ...old];
            });

            client.invalidateQueries({ queryKey: ['commPosts', activeProjectId] });
        };

        const handlePostUpdated = (rawPost) => {
            if (!rawPost) return;

            const formattedItem = formatPostItem(rawPost);
            const targetId = String(formattedItem.id);
            const rawParent = (
                (typeof rawPost.reply === 'object' && rawPost.reply !== null ? (rawPost.reply.id ?? rawPost.reply._id) : rawPost.reply) ??
                (typeof rawPost.reply_id === 'object' && rawPost.reply_id !== null ? (rawPost.reply_id.id ?? rawPost.reply_id._id) : rawPost.reply_id) ??
                rawPost.parentId ??
                rawPost.parent_id
            );
            const isReply = rawParent !== null && rawParent !== undefined && rawParent !== 0 && rawParent !== '';

            if (isReply) {
                const parentId = String(rawParent);
                client.setQueryData(['postReplies', parentId], (oldData) => {
                    if (!oldData || !Array.isArray(oldData.pages)) return oldData;
                    return {
                        ...oldData,
                        pages: oldData.pages.map((page) => ({
                            ...page,
                            replies: (page.replies || []).map((r) =>
                                String(r.id) === targetId ? { ...r, ...formattedItem } : r
                            )
                        }))
                    };
                });
                client.invalidateQueries({ queryKey: ['postReplies', parentId] });
                return;
            }

            client.setQueryData(['commPosts', activeProjectId], (old = []) => {
                if (!Array.isArray(old)) return old;
                return old.map(p =>
                    String(p.id) === targetId
                        ? { ...p, ...formattedItem, replies: p.replies || [] }
                        : p
                );
            });

            client.setQueriesData({ queryKey: ['postReplies'] }, (oldData) => {
                if (!oldData || !Array.isArray(oldData.pages)) return oldData;
                const found = oldData.pages.some((page) =>
                    (page.replies || []).some((r) => String(r.id) === targetId)
                );
                if (!found) return oldData;
                return {
                    ...oldData,
                    pages: oldData.pages.map((page) => ({
                        ...page,
                        replies: (page.replies || []).map((r) =>
                            String(r.id) === targetId ? { ...r, ...formattedItem } : r
                        )
                    }))
                };
            });

            client.invalidateQueries({ queryKey: ['commPosts', activeProjectId] });
        };

        const handlePostDeleted = (id) => {
            const deletedId = String(id || '');
            if (!deletedId) return;

            client.setQueryData(['commPosts', activeProjectId], (old = []) => {
                if (!Array.isArray(old)) return old;
                return old.filter(p => String(p.id) !== deletedId);
            });

            const replyQueries = client.getQueriesData({ queryKey: ['postReplies'] });
            replyQueries.forEach(([qKey, oldData]) => {
                if (!oldData || !Array.isArray(oldData.pages)) return;
                const hasMatch = oldData.pages.some((page) =>
                    (page.replies || []).some((r) => String(r.id) === deletedId)
                );
                if (hasMatch) {
                    client.setQueryData(qKey, (prev) => {
                        if (!prev || !Array.isArray(prev.pages)) return prev;
                        return {
                            ...prev,
                            pages: prev.pages.map((page) => ({
                                ...page,
                                totalCount: typeof page.totalCount === 'number' ? Math.max(0, page.totalCount - 1) : page.totalCount,
                                replies: (page.replies || []).filter((r) => String(r.id) !== deletedId)
                            }))
                        };
                    });
                    client.invalidateQueries({ queryKey: qKey });
                }
            });

            client.removeQueries({ queryKey: ['postReplies', deletedId] });
            client.invalidateQueries({ queryKey: ['commPosts', activeProjectId] });
        };

        // 1. Initial handshake
        eventSource.addEventListener('CONNECTED', (e) => {
            try {
                const data = e.data ? JSON.parse(e.data) : {};
                console.log('SSE connected:', data);
            } catch (err) {
                console.log('SSE connected (raw):', e.data);
            }
        });

        // 2. New post or reply created (named event)
        eventSource.addEventListener('POST_CREATED', (e) => {
            try {
                const event = JSON.parse(e.data);
                console.log('New post (POST_CREATED):', event?.post || event);
                handlePostCreated(event?.post || event?.data || event);
            } catch (err) {
                console.error('Failed to handle POST_CREATED SSE event:', err);
            }
        });

        // 3. Post updated (named event)
        eventSource.addEventListener('POST_UPDATED', (e) => {
            try {
                const event = JSON.parse(e.data);
                console.log('Updated post (POST_UPDATED):', event?.post || event);
                handlePostUpdated(event?.post || event?.data || event);
            } catch (err) {
                console.error('Failed to handle POST_UPDATED SSE event:', err);
            }
        });

        // 4. Post deleted (named event)
        eventSource.addEventListener('POST_DELETED', (e) => {
            try {
                const event = JSON.parse(e.data);
                console.log('Deleted post ID (POST_DELETED):', event?.postId ?? event?.id);
                handlePostDeleted(event?.postId ?? event?.id ?? event);
            } catch (err) {
                console.error('Failed to handle POST_DELETED SSE event:', err);
            }
        });

        // 5. Generic message listener (fallback if backend emits standard unnamed SSE message)
        eventSource.addEventListener('message', (e) => {
            try {
                if (!e.data) return;
                const event = JSON.parse(e.data);
                const eventType = String(event?.type || event?.event || event?.action || '').toUpperCase();
                if (eventType === 'POST_CREATED') {
                    handlePostCreated(event?.post || event?.data || event);
                } else if (eventType === 'POST_UPDATED') {
                    handlePostUpdated(event?.post || event?.data || event);
                } else if (eventType === 'POST_DELETED') {
                    handlePostDeleted(event?.postId ?? event?.id ?? event);
                }
            } catch (err) {
                // Ignore raw or non-JSON heartbeats
            }
        });

        // 6. Periodic heartbeat
        eventSource.addEventListener('HEARTBEAT', () => {
            // connection is alive
        });

        eventSource.onerror = (err) => {
            console.error('SSE connection error:', err);
        };

        return () => {
            eventSource.close();
        };
    }, [activeProjectId, isGlobalChat, isAffiliated, client, formatPostItem]);

    const [isCreatePostOpen, setIsCreatePostOpen] = useState(false);
    const [submittingPost, setSubmittingPost] = useState(false);
    const [toast, setToast] = useState(null);
    const [lightbox, setLightbox] = useState(null);

    const handleOpenImageLightbox = useCallback((src, alt, sourceEl) => {
        if (!src || !sourceEl) return;
        const rect = sourceEl.getBoundingClientRect();
        const imgEl = sourceEl.querySelector('img');
        setLightbox({
            src,
            alt,
            sourceEl,
            sourceRect: {
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height
            },
            naturalWidth: imgEl?.naturalWidth || rect.width,
            naturalHeight: imgEl?.naturalHeight || rect.height
        });
    }, []);

    // Project Users Modal state
    const [projectUsersModal, setProjectUsersModal] = useState({
        isOpen: false,
        title: 'Project Users',
        users: []
    });

    const showToast = (message, type = 'success') => {
        setToast({ message, type });
    };

    const handleSelectProject = (projId) => {
        const normalizedId = projId ? String(projId) : 'global';
        if (normalizedId === String(activeProjectId)) return;
        setActiveProjectId(normalizedId);
        if (normalizedId === 'global') {
            setSearchParams({});
        } else {
            setSearchParams({ project: normalizedId });
        }
    };

    const activeProject = useMemo(() => (
        activeProjectDetails || (isGlobalChat ? {
            id: null,
            isGlobal: true,
            title: 'Global Discussion',
            desc: 'For all users',
            status: 'ACTIVE',
            owner: 'All Users',
            users: [{ id: '1', fullname: 'All Users', username: 'everyone', image: DEFAULT_AVATAR_URL, _isFallbackMock: true }]
        } : (projects.find(p => String(p.id) === String(activeProjectId)) || projects[0]))
    ), [activeProjectDetails, isGlobalChat, projects, activeProjectId]);

    const showLoading = loadingPosts && currentPosts === undefined;

    const {
        showReload: showProjectsReload,
        isReloading: isProjectsReloading,
        handleReload: onProjectsReloadClick
    } = useReloadTimeout({
        loading: loadingProjects || fetchingProjects,
        error: projectsError,
        hasData: projects.length > 0,
        onReload: () => refetchProjects({ cancelRefetch: true })
    });

    const {
        showReload: showPostsReload,
        isReloading: isPostsReloading,
        handleReload: onPostsReloadClick
    } = useReloadTimeout({
        loading: showLoading || fetchingPosts,
        error: postsError,
        hasData: Array.isArray(currentPosts),
        onReload: () => refetchPosts({ cancelRefetch: true })
    });

    // Resolve numeric user IDs of everyone involved in the active project (excluding the actor)
    const resolveProjectRecipientIds = useCallback(async (actorNumericId) => {
        const idSet = new Set();

        const addCandidate = (raw) => {
            if (raw === null || raw === undefined) return;
            let candidateId = null;
            if (typeof raw === 'object') {
                if (raw._isFallbackMock) return;
                const rawVal = raw.id ?? raw.ID ?? raw.Id ?? raw._id ?? raw.userId ?? raw.user_id;
                if (rawVal !== undefined && rawVal !== null && /^\d+$/.test(String(rawVal).trim())) {
                    candidateId = Number(String(rawVal).trim());
                } else {
                    const resolved = resolveAuthorUserId(rawVal, raw.username, raw.fullname || raw.name, usersMapRef.current);
                    if (/^\d+$/.test(String(resolved))) {
                        candidateId = Number(resolved);
                    }
                }
            } else {
                const str = String(raw).trim();
                if (/^\d+$/.test(str)) {
                    candidateId = Number(str);
                } else if (str) {
                    const resolved = resolveAuthorUserId(null, str, str, usersMapRef.current);
                    if (/^\d+$/.test(String(resolved))) {
                        candidateId = Number(resolved);
                    }
                }
            }

            if (candidateId !== null && !Number.isNaN(candidateId) && candidateId > 0 && candidateId !== actorNumericId) {
                idSet.add(candidateId);
            }
        };

        if (isGlobalChat) {
            (allUsers || []).forEach(addCandidate);
            return Array.from(idSet);
        }

        if (Array.isArray(activeProjectDetails?.users)) {
            activeProjectDetails.users.forEach(addCandidate);
        }

        const matchedProj = projects.find(p => String(p.id) === String(activeProjectId));
        if (Array.isArray(matchedProj?.users)) {
            matchedProj.users.forEach(addCandidate);
        }

        const ownerRaw = activeProjectDetails?.owner || matchedProj?.owner;
        if (ownerRaw && String(ownerRaw).toLowerCase() !== 'all users') {
            addCandidate(ownerRaw);
        }

        if (idSet.size === 0 && activeProjectId && activeProjectId !== 'global') {
            try {
                const pUsersRes = await request.get(`/api/users?projectId=${encodeURIComponent(activeProjectId)}`);
                const uList = Array.isArray(pUsersRes) ? pUsersRes : (Array.isArray(pUsersRes?.data) ? pUsersRes.data : []);
                uList.forEach(addCandidate);
            } catch (err) {
                // Ignore fallback fetch errors
            }
        }

        return Array.from(idSet);
    }, [isGlobalChat, allUsers, activeProjectDetails, projects, activeProjectId]);

    // Dispatch POST /api/notifications to project members for new posts and replies
    const sendProjectNotification = useCallback(async ({ type, resolvedProjectId }) => {
        try {
            const rawActorId = (currentUser?.id && currentUser.id !== '?')
                ? String(currentUser.id)
                : resolveAuthorUserId(null, currentUser?.username, currentUser?.fullname, usersMapRef.current);
            const actorId = /^\d+$/.test(rawActorId) ? Number(rawActorId) : 1;

            const recipientIds = await resolveProjectRecipientIds(actorId);
            if (!recipientIds || recipientIds.length === 0) return;

            const actorHandle = String(currentUser?.username || currentUser?.fullname || 'User')
                .replace(/^@+/, '')
                .trim();
            const projectName = activeProject?.title || (isGlobalChat ? 'Global Discussion' : `Project ${resolvedProjectId}`);
            const message = type === 'Reply'
                ? `@${actorHandle} replied to a post in ${projectName}`
                : `@${actorHandle} created a new post in ${projectName}`;
            const link = isGlobalChat || resolvedProjectId === null || resolvedProjectId === undefined
                ? '/communication'
                : `/communication?project=${resolvedProjectId}`;

            await request.post('/api/notifications', {
                recipientIds,
                actorId,
                type,
                message,
                link
            });
        } catch (notifErr) {
            console.warn(`Failed to send ${type} notification:`, notifErr);
        }
    }, [currentUser, resolveProjectRecipientIds, activeProject, isGlobalChat]);

    // Add New Post Handler
    const handleCreatePost = async (title, content, imageFiles = []) => {
        if (!activeProjectId || (!isGlobalChat && !isAffiliated)) return;

        const isUserBlocked = String(currentUser.status || '').toUpperCase() === 'BLOCKED' || String(currentUser.status || '').toUpperCase() === 'BANNED';
        if (isUserBlocked) {
            showToast('You are blocked from creating posts.', 'error');
            return;
        }

        setSubmittingPost(true);

        try {
            const requestStartTime = Date.now();
            const formattedImages = await uploadAndFormatPostImages(imageFiles);

            const resolvedProjectId = isGlobalChat ? null : (Number(activeProjectId) || activeProjectId);
            const payload = {
                title: title.trim(),
                description: content.trim(),
                reply: null,
                projectId: resolvedProjectId,
                images: formattedImages
            };

            let createdItem = null;
            let postError = null;

            try {
                createdItem = await request.post('/api/posts', payload);
            } catch (pErr1) {
                postError = pErr1;
                try {
                    createdItem = await request.post('/api/post', payload);
                    postError = null;
                } catch (pErr2) {
                    postError = pErr2;
                }
            }

            if (postError) {
                throw postError;
            }

            const itemData = createdItem?.data || createdItem;
            const createdPostId = itemData?.id ?? itemData?._id ?? itemData?.post?.id ?? null;
            const responseImages = Array.isArray(itemData?.images) && itemData.images.length > 0
                ? normalizePostImages(itemData.images, createdPostId)
                : formattedImages.map((img) => ({
                    post_id: createdPostId,
                    image_url: img.image_url,
                    public_id: img.public_id,
                    display_order: img.display_order
                }));

            const newPost = {
                id: createdPostId || Date.now(),
                _optimistic: !createdPostId,
                reply: null,
                project_id: resolvedProjectId,
                authorId: String(currentUser.id || '1'),
                author: currentUser.fullname || currentUser.username || 'User',
                authorHandle: currentUser.username || 'User',
                avatar: resolveUserAvatar(currentUser),
                title,
                content,
                images: responseImages,
                timestamp: 'Just now',
                replies: []
            };

            // Update TanStack query cache optimistically (deduplicating against SSE) and invalidate
            client.setQueryData(['commPosts', activeProjectId], (old = []) => {
                if (!Array.isArray(old)) return [newPost];
                if (createdPostId && old.some(p => String(p.id) === String(createdPostId))) {
                    return old.map(p =>
                        String(p.id) === String(createdPostId)
                            ? { ...newPost, ...p, replies: p.replies || [] }
                            : p
                    );
                }
                if (!createdPostId && old.some(p =>
                    (p._receivedAt || 0) >= requestStartTime &&
                    String(p.title || '').trim() === String(title || '').trim() &&
                    String(p.content || '').trim() === String(content || '').trim()
                )) {
                    return old;
                }
                return [newPost, ...old];
            });
            client.invalidateQueries({ queryKey: ['commPosts', activeProjectId] });

            sendProjectNotification({
                type: 'Post',
                resolvedProjectId
            });

            showToast('Post created successfully.', 'success');
            setIsCreatePostOpen(false);
        } catch (err) {
            console.error('Failed to create post (POST /api/posts):', err);
            const errStatus = err.response?.status;
            const errMessage = err.response?.data?.message || err.response?.data?.error || err?.message ||
                (errStatus === 401 || errStatus === 403
                    ? 'You are not authorized to create posts.'
                    : 'Failed to create post. Please try again.');
            showToast(errMessage, 'error');
        } finally {
            setSubmittingPost(false);
        }
    };

    // Add Reply Handler
    const handleAddReply = async (postId, replyContent, imageFiles = []) => {
        if (!activeProjectId || (!isGlobalChat && !isAffiliated)) return false;
        if (!replyContent || !replyContent.trim()) return false;

        const isUserBlocked = String(currentUser.status || '').toUpperCase() === 'BLOCKED' || String(currentUser.status || '').toUpperCase() === 'BANNED';
        if (isUserBlocked) {
            showToast('You are blocked from sending replies.', 'error');
            return false;
        }

        try {
            const requestStartTime = Date.now();
            const formattedImages = await uploadAndFormatPostImages(imageFiles);
            const resolvedProjectId = isGlobalChat ? null : (Number(activeProjectId) || activeProjectId);
            const payload = {
                title: null,
                description: replyContent.trim(),
                reply: Number(postId) || postId,
                reply_id: Number(postId) || postId,
                project_id: resolvedProjectId,
                projectId: resolvedProjectId,
                images: formattedImages
            };

            let createdReply = null;
            let replyError = null;

            try {
                createdReply = await request.post('/api/posts', payload);
            } catch (rErr1) {
                replyError = rErr1;
                try {
                    createdReply = await request.post('/api/post', payload);
                    replyError = null;
                } catch (rErr2) {
                    replyError = rErr2;
                }
            }

            if (replyError) {
                throw replyError;
            }

            const rData = createdReply?.data || createdReply;
            const createdReplyId = rData?.id ?? rData?._id ?? rData?.post?.id ?? null;
            const responseImages = Array.isArray(rData?.images) && rData.images.length > 0
                ? normalizePostImages(rData.images, createdReplyId)
                : formattedImages.map((img) => ({
                    post_id: createdReplyId,
                    image_url: img.image_url,
                    public_id: img.public_id,
                    display_order: img.display_order
                }));

            const newReply = {
                id: createdReplyId || Date.now(),
                _optimistic: !createdReplyId,
                reply: Number(postId) || postId,
                project_id: resolvedProjectId,
                authorId: String(currentUser.id || '1'),
                author: currentUser.fullname || currentUser.username || 'User',
                authorHandle: currentUser.username || 'User',
                avatar: resolveUserAvatar(currentUser),
                content: replyContent,
                images: responseImages,
                created_at: rData?.created_at || rData?.createdAt || new Date().toISOString(),
                timestamp: 'Just now'
            };

            const normalizedParentId = String(postId);
            client.setQueryData(['postReplies', normalizedParentId], (oldData) =>
                insertReplyIntoPages(oldData, newReply, requestStartTime)
            );
            client.invalidateQueries({ queryKey: ['postReplies', normalizedParentId] });

            sendProjectNotification({
                type: 'Reply',
                resolvedProjectId
            });

            showToast('Reply sent.', 'success');
            return true;
        } catch (err) {
            console.error(`Failed to send reply to post ${postId}:`, err);
            const errStatus = err.response?.status;
            const errMessage = err.response?.data?.message || err.response?.data?.error || err?.message ||
                (errStatus === 401 || errStatus === 403
                    ? 'You are not authorized to send replies.'
                    : 'Failed to send reply. Please try again.');
            showToast(errMessage, 'error');
            return false;
        }
    };

    // Delete Post or Reply Handler (exclusive to author, ADMIN, and GOD)
    const handleDeleteMessage = async (targetId, type = 'post', parentPostId = null) => {
        if (!targetId) return;

        const label = type === 'reply' ? 'reply' : 'post';
        if (!window.confirm(`Are you sure you want to delete this ${label}?`)) {
            return;
        }

        const deletedId = String(targetId);
        const cachedPosts = client.getQueryData(['commPosts', activeProjectId]) || currentPosts || [];
        const extractImagePublicIds = (item) => {
            if (!item || !Array.isArray(item.images)) return [];
            return item.images
                .map((img) => (typeof img === 'object' && img !== null ? (img.public_id || img.publicId || '') : ''))
                .filter((pubId) => Boolean(pubId) && pubId !== PLACEHOLDER_IMAGE_PUBLIC_ID);
        };

        const publicIdsToDestroy = [];
        if (type === 'reply') {
            const replyQueries = parentPostId
                ? [[['postReplies', String(parentPostId)], client.getQueryData(['postReplies', String(parentPostId)])]]
                : client.getQueriesData({ queryKey: ['postReplies'] });
            for (const [, qData] of replyQueries) {
                if (!qData || !Array.isArray(qData.pages)) continue;
                for (const page of qData.pages) {
                    const targetReply = (page.replies || []).find(r => String(r.id) === deletedId);
                    if (targetReply) {
                        publicIdsToDestroy.push(...extractImagePublicIds(targetReply));
                        break;
                    }
                }
            }
        } else if (Array.isArray(cachedPosts)) {
            const targetPost = cachedPosts.find(p => String(p.id) === deletedId);
            if (targetPost) {
                publicIdsToDestroy.push(...extractImagePublicIds(targetPost));
            }
            const postRepliesData = client.getQueryData(['postReplies', deletedId]);
            if (postRepliesData && Array.isArray(postRepliesData.pages)) {
                postRepliesData.pages.forEach((page) => {
                    (page.replies || []).forEach((r) => {
                        publicIdsToDestroy.push(...extractImagePublicIds(r));
                    });
                });
            }
        }
        const uniquePublicIds = [...new Set(publicIdsToDestroy)];

        try {
            let deleteError = null;

            try {
                await request.delete(`/api/posts/${encodeURIComponent(targetId)}`);
            } catch (dErr1) {
                deleteError = dErr1;
                try {
                    await request.delete(`/api/post/${encodeURIComponent(targetId)}`);
                    deleteError = null;
                } catch (dErr2) {
                    deleteError = dErr2;
                }
            }

            if (deleteError) {
                throw deleteError;
            }

            if (uniquePublicIds.length > 0) {
                await Promise.all(
                    uniquePublicIds.map((pubId) =>
                        deleteMediaFile(pubId, 'image').catch((cleanupErr) => {
                            console.warn(`Failed to delete image (${pubId}) from Cloudinary:`, cleanupErr);
                        })
                    )
                );
            }

            if (type === 'reply') {
                const targetKeys = parentPostId
                    ? [['postReplies', String(parentPostId)]]
                    : client.getQueriesData({ queryKey: ['postReplies'] }).map(([k]) => k);
                targetKeys.forEach((qKey) => {
                    client.setQueryData(qKey, (oldData) => {
                        if (!oldData || !Array.isArray(oldData.pages)) return oldData;
                        return {
                            ...oldData,
                            pages: oldData.pages.map((page) => ({
                                ...page,
                                totalCount: typeof page.totalCount === 'number' ? Math.max(0, page.totalCount - 1) : page.totalCount,
                                replies: (page.replies || []).filter((r) => String(r.id) !== deletedId)
                            }))
                        };
                    });
                    client.invalidateQueries({ queryKey: qKey });
                });
            } else {
                client.setQueryData(['commPosts', activeProjectId], (old = []) => {
                    if (!Array.isArray(old)) return old;
                    return old.filter(p => String(p.id) !== deletedId);
                });
                client.removeQueries({ queryKey: ['postReplies', deletedId] });
                client.invalidateQueries({ queryKey: ['commPosts', activeProjectId] });
            }

            showToast(`${type === 'reply' ? 'Reply' : 'Post'} deleted successfully.`, 'success');
        } catch (err) {
            console.error(`Failed to delete ${label} (${targetId}):`, err);
            const errStatus = err.response?.status;
            const errMessage = err.response?.data?.message || err.response?.data?.error ||
                (errStatus === 401 || errStatus === 403
                    ? `You are not authorized to delete this ${label}.`
                    : `Failed to delete ${label}. Please try again.`);
            showToast(errMessage, 'error');
        }
    };

    // Message Info Modal state
    const [infoModal, setInfoModal] = useState({
        isOpen: false,
        data: null
    });

    // Edit Post Modal state
    const [editPostModal, setEditPostModal] = useState({
        isOpen: false,
        post: null
    });

    // Edit Reply Modal state
    const [editReplyModal, setEditReplyModal] = useState({
        isOpen: false,
        postId: null,
        reply: null
    });

    const handleOpenInfo = (infoData) => {
        setInfoModal({
            isOpen: true,
            data: infoData
        });
    };

    const handleOpenEditPost = (post) => {
        setEditPostModal({
            isOpen: true,
            post: post
        });
    };

    const handleOpenEditReply = (postId, reply) => {
        setEditReplyModal({
            isOpen: true,
            postId: postId,
            reply: reply
        });
    };

    const handleSaveEditPost = async (postId, newTitle, newContent) => {
        setSubmittingPost(true);
        try {
            try {
                await request.put(`/api/posts/${postId}`, {
                    title: newTitle,
                    description: newContent,
                    content: newContent,
                    desc: newContent
                });
            } catch (err) {
                console.warn('Backend edit post notification:', err);
            }

            client.setQueryData(['commPosts', activeProjectId], (old = []) =>
                old.map(p => {
                    if (String(p.id) === String(postId)) {
                        return { ...p, title: newTitle, content: newContent };
                    }
                    return p;
                })
            );
            client.invalidateQueries({ queryKey: ['commPosts', activeProjectId] });

            setEditPostModal({ isOpen: false, post: null });
            showToast('Post updated successfully.', 'success');
        } catch (err) {
            showToast('Failed to update post.', 'error');
        } finally {
            setSubmittingPost(false);
        }
    };

    const handleSaveEditReply = async (postId, replyId, newContent) => {
        try {
            try {
                await request.put(`/api/posts/${replyId}`, {
                    description: newContent,
                    content: newContent,
                    desc: newContent
                });
            } catch (err) {
                console.warn('Backend edit reply notification:', err);
            }

            const normalizedParentId = String(postId);
            client.setQueryData(['postReplies', normalizedParentId], (oldData) => {
                if (!oldData || !Array.isArray(oldData.pages)) return oldData;
                return {
                    ...oldData,
                    pages: oldData.pages.map((page) => ({
                        ...page,
                        replies: (page.replies || []).map((r) =>
                            String(r.id) === String(replyId) ? { ...r, content: newContent } : r
                        )
                    }))
                };
            });
            client.invalidateQueries({ queryKey: ['postReplies', normalizedParentId] });

            setEditReplyModal({ isOpen: false, postId: null, reply: null });
            showToast('Reply updated successfully.', 'success');
        } catch (err) {
            showToast('Failed to update reply.', 'error');
        }
    };

    const handleReport = (item) => {
        navigate('/report', {
            state: {
                type: item.type || 'post',
                id: item.id,
                username: item.username,
                fullname: item.fullname,
                project: item.project || activeProject?.title || 'Global Discussion',
                projectId: item.projectId || activeProject?.id,
                content: item.content
            }
        });
    };

    // User avatars for banner
    const bannerUsers = activeProject?.users || [];
    const displayedBannerUsers = bannerUsers.slice(0, 5);
    const extraUsersCount = Math.max(0, bannerUsers.length - 5);
    const bannerUsersText = isGlobalChat
        ? 'All Users'
        : (bannerUsers.length > 0
            ? bannerUsers.map(u => u.fullname || u.name || u.username || 'User').join(', ')
            : 'vcerianman, Ngo Lo Do, KDT, Khang nig');

    const handleOpenProjectUsers = () => {
        if (!activeProject) return;
        setProjectUsersModal({
            isOpen: true,
            title: isGlobalChat ? 'Global Discussion Members:' : `${activeProject.title || 'Project'} USERS:`,
            users: bannerUsers.length > 0 ? bannerUsers : []
        });
    };

    const isUnauthorizedProjectView = !isGlobalChat && !isCheckingAffiliation && !isAffiliated;

    return (
        <div className="communication-page-wrapper">
            <div id="navbar-root">
                <NavBar
                    userId={currentUser.id}
                    fullName={currentUser.fullname}
                    userName={currentUser.username}
                    userImg={currentUser.image}
                    userRole={currentUser.role}
                />
            </div>

            {/* Notification Toast */}
            {toast && (
                <Notification
                    message={toast.message}
                    type={toast.type}
                    onClose={() => setToast(null)}
                />
            )}

            <div className="communication-container">
                {/* Top Page Header */}
                <div className="communication-top-header">
                    <h1 className="communication-top-title">Communication</h1>
                </div>

                {/* Main Content Layout */}
                <div className="communication-layout">
                    {/* Left Sidebar: Involved Project Titles + Bottom Global Chat Tab */}
                    <div className="communication-sidebar-card">
                        <div className="communication-sidebar-projects-list">
                            <div className="communication-sidebar-section-title">Projects</div>
                            {showProjectsReload ? (
                                <div className="communication-reload-center-box">
                                    <ReloadButton onReload={onProjectsReloadClick} isLoading={isProjectsReloading} title="Reload projects" />
                                </div>
                            ) : loadingProjects && projects.length === 0 ? (
                                <div className="communication-sidebar-loading">Loading projects...</div>
                            ) : projects.length > 0 ? (
                                projects.map((proj) => (
                                    <button
                                        key={proj.id}
                                        type="button"
                                        className={`communication-tab-item ${String(activeProjectId) === String(proj.id) ? 'active' : ''}`}
                                        onClick={() => handleSelectProject(proj.id)}
                                        title={proj.title}
                                    >
                                        {proj.title}
                                    </button>
                                ))
                            ) : (
                                <div className="communication-sidebar-empty">No involved projects</div>
                            )}
                        </div>

                        {/* Separated Global Discussion Tab at the bottom */}
                        <div className="communication-sidebar-footer">
                            <button
                                type="button"
                                className={`communication-tab-item global-chat-tab ${activeProjectId === 'global' ? 'active' : ''}`}
                                onClick={() => handleSelectProject('global')}
                                title="Global Discussion"
                            >
                                <span className="global-chat-tab-icon">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                                        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z" />
                                    </svg>
                                </span>
                                Global Discussion
                            </button>
                        </div>
                    </div>

                    {/* Right Content Area */}
                    {isUnauthorizedProjectView ? (
                        <div
                            className="communication-unauthorized-notice"
                            style={{
                                flex: 1,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                minHeight: '360px',
                                backgroundColor: '#ffffff',
                                borderRadius: '14px',
                                border: '1px solid #e2e8f0',
                                padding: '32px',
                                textAlign: 'center',
                                color: '#d93025',
                                fontWeight: 600,
                                fontSize: '1.1rem'
                            }}
                        >
                            You are not authorized to view this communication board!
                        </div>
                    ) : isCheckingAffiliation ? (
                        <div className="communication-content-area">
                            <div className="communication-posts-main-card">
                                <div className="posts-empty-state">
                                    <p>Checking project access...</p>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="communication-content-area">
                            {/* Top Project Banner Card */}
                            {activeProject && (
                                <div className={`communication-project-banner ${isGlobalChat ? 'status-active global-banner' : getProjectStatusClass(activeProject.status)}`}>
                                    {/* Left Side: Title & Description */}
                                    <div className="banner-left-section">
                                        <div className="banner-project-title-row">
                                            <span className="banner-project-title">{activeProject.title}</span>
                                            {activeProject.id && (
                                                <span className="banner-project-id">(id:{activeProject.id})</span>
                                            )}
                                            {isGlobalChat && (
                                                <span className="banner-project-id banner-global-badge">Public</span>
                                            )}
                                        </div>
                                        <div className="banner-project-desc">
                                            {activeProject.desc || activeProject.description || 'Project collaboration and team discussions'}
                                        </div>
                                    </div>

                                    {/* Middle Section: Users list and avatars */}
                                    <div className="banner-middle-section">
                                        <div className="banner-users-header">
                                            <div className="banner-users-label" title={`Users: ${bannerUsersText}`}>
                                                Users: <span>{bannerUsersText}</span>
                                            </div>
                                            <button
                                                type="button"
                                                className="banner-info-circle-btn"
                                                title="View involved users"
                                                aria-label="View involved users"
                                                onClick={handleOpenProjectUsers}
                                            >
                                                <svg viewBox="0 0 24 24" width="22" height="22" fill="#60646c">
                                                    <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z" />
                                                </svg>
                                            </button>
                                        </div>
                                        <div className="banner-avatars-row">
                                            {displayedBannerUsers.map((u, idx) => (
                                                <img
                                                    key={u.id || idx}
                                                    src={resolveUserAvatar(u)}
                                                    alt={u.fullname || u.username}
                                                    className="banner-user-avatar"
                                                    title={`${u.fullname || u.username} (@${u.username})`}
                                                    onError={(e) => {
                                                        e.target.onerror = null;
                                                        e.target.src = DEFAULT_AVATAR_URL;
                                                    }}
                                                />
                                            ))}
                                            {extraUsersCount > 0 && (
                                                <span className="banner-users-extra-badge">+{extraUsersCount}</span>
                                            )}
                                        </div>
                                    </div>

                                    {/* Right Section: Status & Owner */}
                                    <div className="banner-right-section">
                                        <div className="banner-status-text">
                                            Status: <strong>{activeProject.status || 'ACTIVE'}</strong>
                                        </div>
                                        <div className="banner-owner-text">
                                            owner: @{activeProject.owner || 'KDT'}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Posts Header */}
                            <div className="posts-heading-row">
                                <h2 className="posts-section-title">Posts</h2>
                            </div>

                            {/* Main White Card containing scrollable Posts */}
                            <div className="communication-posts-main-card">
                                {showPostsReload ? (
                                    <div className="communication-reload-center-box">
                                        <ReloadButton
                                            onReload={onPostsReloadClick}
                                            isLoading={isPostsReloading}
                                            title="Reload posts"
                                        />
                                    </div>
                                ) : showLoading ? (
                                    <div className="posts-empty-state">
                                        <p>Loading discussions...</p>
                                    </div>
                                ) : !currentPosts || currentPosts.length === 0 ? (
                                    <div className="posts-empty-state">
                                        <p>No posts in <strong>{activeProject?.title}</strong> yet.</p>
                                        <p className="posts-empty-subtitle">Be the first to share an update or start a discussion!</p>
                                    </div>
                                ) : (
                                    <div className="posts-list-wrapper">
                                        {currentPosts.map((post) => (
                                            <PostCard
                                                key={post.id}
                                                post={post}
                                                formatPostItem={formatPostItem}
                                                onAddReply={handleAddReply}
                                                onImageClick={handleOpenImageLightbox}
                                                onError={(msg) => showToast(msg, 'error')}
                                                currentUser={currentUser}
                                                usersMap={usersMap}
                                                projectTitle={activeProject?.title || (isGlobalChat ? 'Global Discussion' : 'Current Project')}
                                                projectId={activeProject?.id}
                                                onOpenInfo={handleOpenInfo}
                                                onOpenEditPost={handleOpenEditPost}
                                                onOpenEditReply={handleOpenEditReply}
                                                onDelete={handleDeleteMessage}
                                                onReport={handleReport}
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>

                            {/* Create New Post Button */}
                            <div className="create-post-btn-row">
                                <button
                                    type="button"
                                    className="btn-create-new-post"
                                    onClick={() => setIsCreatePostOpen(true)}
                                >
                                    Create new post
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Create Post Modal */}
            <CreatePostModal
                isOpen={isCreatePostOpen}
                onClose={() => setIsCreatePostOpen(false)}
                onSubmit={handleCreatePost}
                onError={(msg) => showToast(msg, 'error')}
                projectTitle={activeProject?.title || (isGlobalChat ? 'Global Discussion' : 'Current Project')}
                isSubmitting={submittingPost}
            />

            {/* Project Users Modal */}
            <ProjectUsersModal
                isOpen={projectUsersModal.isOpen}
                onClose={() => setProjectUsersModal(prev => ({ ...prev, isOpen: false }))}
                title={projectUsersModal.title}
                users={projectUsersModal.users}
                usersMap={usersMap}
            />

            {/* Message Info Modal */}
            <MessageInfoModal
                isOpen={infoModal.isOpen}
                onClose={() => setInfoModal({ isOpen: false, data: null })}
                info={infoModal.data}
            />

            {/* Edit Post Modal */}
            <EditPostModal
                isOpen={editPostModal.isOpen}
                onClose={() => setEditPostModal({ isOpen: false, post: null })}
                onSave={handleSaveEditPost}
                post={editPostModal.post}
                isSubmitting={submittingPost}
            />

            {/* Edit Reply Modal */}
            <EditReplyModal
                isOpen={editReplyModal.isOpen}
                onClose={() => setEditReplyModal({ isOpen: false, postId: null, reply: null })}
                onSave={handleSaveEditReply}
                postId={editReplyModal.postId}
                reply={editReplyModal.reply}
                isSubmitting={false}
            />

            {/* Expanded Image Lightbox */}
            {lightbox && (
                <ImageLightboxModal
                    lightbox={lightbox}
                    onClosed={() => setLightbox(null)}
                />
            )}
        </div>
    );
}

function Communication() {
    return <CommunicationContent />;
}

export default Communication;