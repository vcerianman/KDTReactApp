import React, { useState, useRef, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import request from './api/Request';
import useCurrentUser, { DEFAULT_AVATAR_URL } from './useCurrentUser';
import { resolveUserAvatar } from './utils';
import { useTheme } from './useTheme';
import './AiChat.css';

const INITIAL_MESSAGES = [
    {
        id: 'seed-1',
        role: 'assistant',
        content: "hi, im kdt's assistant lol\ni work here ofc\nsuch a great place to work!",
        route: null,
        routeLabel: null,
        isSeed: true
    },
];

const MAX_CLIENT_HISTORY = 4;
const MAX_INPUT_CHARS = 280;

const GENERIC_FALLBACK_REPLIES = [
    "I couldn't quite understand the question, could you please rephrase it?",
    "I'm not sure what you meant there, can you give me a bit more detail?",
    "Could you try asking that in a slightly different way so I can help?",
    "I didn't catch that clearly, can you clarify what you're looking for on Taskflow?",
    "Sorry, I couldn't process that right now, could you try wording it differently?"
];

function pickRandomFallbackReply() {
    return GENERIC_FALLBACK_REPLIES[Math.floor(Math.random() * GENERIC_FALLBACK_REPLIES.length)];
}

function isInternalServerError(text) {
    return String(text || '').toLowerCase().includes('internal server error');
}

export default function AiChat({ userImg, theme }) {
    const [isChatVisible, setIsChatVisible] = useState(true);
    const [input, setInput] = useState('');
    const [loading, setLoading] = useState(false);
    const [messages, setMessages] = useState(INITIAL_MESSAGES);

    const location = useLocation();
    const navigate = useNavigate();
    const { currentUser } = useCurrentUser();
    const { isDark: themeIsDark } = useTheme();
    const isDark = theme ? theme === 'dark' : themeIsDark;
    const bottomRef = useRef(null);
    const lastSentAtRef = useRef(0);

    const userAvatar = userImg || resolveUserAvatar(currentUser, DEFAULT_AVATAR_URL);

    const pathname = String(location.pathname || '').toLowerCase().replace(/\/+$/, '') || '/';
    const isAuthScreen = pathname === '/login' || pathname === '/signup' || pathname === '/sign-up';
    const isLoggedIn = Boolean(currentUser && currentUser.id && currentUser.id !== '?');
    const userStatus = String(currentUser?.status || '').toUpperCase();
    const isBanned = Boolean(
        userStatus.includes('BLOCK') ||
        userStatus.includes('BAN') ||
        userStatus === 'DEACTIVATED' ||
        currentUser?.blocked === true ||
        currentUser?.banned === true
    );
    const shouldShowChat = isLoggedIn && !isAuthScreen && !isBanned;

    useEffect(() => {
        if (shouldShowChat && isChatVisible) {
            bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
        }
    }, [messages, isChatVisible, loading, shouldShowChat]);

    const handleSendReply = async (e) => {
        e.preventDefault();
        const trimmed = input.trim();
        if (!trimmed || loading) return;

        // Small client-side guard to avoid accidental rapid-fire bursts against Groq 30 RPM / 6k TPM
        const now = Date.now();
        if (now - lastSentAtRef.current < 1200) return;
        lastSentAtRef.current = now;

        const userMsg = {
            id: `user-${now}`,
            role: 'user',
            content: trimmed.slice(0, MAX_INPUT_CHARS),
            route: null,
            routeLabel: null,
            isSeed: false
        };

        const nextMessages = [...messages, userMsg];
        setMessages(nextMessages);
        setInput('');
        setLoading(true);

        // Exclude initial demo banter so every API call stays minimal in token count
        const apiHistory = nextMessages
            .filter((m) => !m.isSeed)
            .slice(-MAX_CLIENT_HISTORY)
            .map(({ role, content }) => ({
                role,
                content: String(content || '').slice(0, MAX_INPUT_CHARS)
            }));

        try {
            const res = await request.post('/api/chat', {
                messages: apiHistory,
                currentPage: `${location.pathname}${location.search}`,
                userRole: currentUser?.role || 'USER'
            });
            const data = res?.data || res || {};
            const rawReply = data.reply;
            const hasInternalErr =
                isInternalServerError(data.error) ||
                isInternalServerError(data.message) ||
                isInternalServerError(rawReply);

            setMessages((prev) => [
                ...prev,
                {
                    id: `ai-${Date.now()}`,
                    role: 'assistant',
                    content: hasInternalErr || !rawReply
                        ? pickRandomFallbackReply()
                        : rawReply,
                    route: hasInternalErr ? null : (data.route || null),
                    routeLabel: hasInternalErr ? null : (data.routeLabel || null),
                    isSeed: false
                }
            ]);
        } catch (err) {
            const status = err?.response?.status;
            const serverErrMsg = err?.response?.data?.error || err?.response?.data?.message || '';
            const shouldUseGenericFallback =
                !err?.response ||
                status >= 500 ||
                isInternalServerError(serverErrMsg) ||
                isInternalServerError(err?.message) ||
                !serverErrMsg;

            setMessages((prev) => [
                ...prev,
                {
                    id: `ai-err-${Date.now()}`,
                    role: 'assistant',
                    content: shouldUseGenericFallback ? pickRandomFallbackReply() : serverErrMsg,
                    route: null,
                    routeLabel: null,
                    isSeed: false
                }
            ]);
        } finally {
            setLoading(false);
        }
    };

    if (!shouldShowChat) {
        return null;
    }

    return (
        <div
            className={`ai-chat-widget${isDark ? ' dark-mode' : ''}`}
            role="region"
            aria-label="KDT's AI Assistant"
        >
            <div className="ai-chat-header">
                <h3 className="ai-chat-title">KDT's AI Assistant</h3>
                <button
                    type="button"
                    className={`ai-chat-toggle-btn${isChatVisible ? '' : ' collapsed'}`}
                    onClick={() => setIsChatVisible((prev) => !prev)}
                    aria-expanded={isChatVisible}
                    aria-label={isChatVisible ? 'Hide chat' : 'Show chat'}
                    title={isChatVisible ? 'Hide chat' : 'Show chat'}
                >
                    <svg
                        className="ai-chat-caret-icon"
                        viewBox="0 0 24 24"
                        width="22"
                        height="22"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    >
                        <polyline points="6 9 12 15 18 9" />
                    </svg>
                </button>
            </div>

            {isChatVisible && (
                <div className="ai-chat-body">
                    <div className="ai-chat-messages">
                        <div className="ai-chat-timestamp">9:08 Today</div>

                        {messages.map((msg) => {
                            const isAssistant = msg.role === 'assistant';
                            return (
                                <div
                                    key={msg.id}
                                    className={`ai-chat-row ${isAssistant ? 'assistant' : 'user'}`}
                                >
                                    {isAssistant && (
                                        <span className="ai-chat-ai-avatar" aria-hidden="true">
                                            AI
                                        </span>
                                    )}

                                    <div className={`ai-chat-bubble ${isAssistant ? 'assistant' : 'user'}`}>
                                        <div>{msg.content}</div>
                                        {isAssistant && msg.route && (
                                            <button
                                                type="button"
                                                className="ai-chat-nav-btn"
                                                onClick={() => navigate(msg.route)}
                                            >
                                                {msg.routeLabel || `Go to ${msg.route}`} &rarr;
                                            </button>
                                        )}
                                    </div>

                                    {!isAssistant && (
                                        <img
                                            src={userAvatar}
                                            alt={currentUser?.fullname || currentUser?.username || 'User'}
                                            className="ai-chat-user-avatar"
                                            onError={(e) => {
                                                e.target.onerror = null;
                                                e.target.src = DEFAULT_AVATAR_URL;
                                            }}
                                        />
                                    )}
                                </div>
                            );
                        })}

                        {loading && (
                            <div className="ai-chat-row assistant">
                                <span className="ai-chat-ai-avatar" aria-hidden="true">
                                    AI
                                </span>
                                <div className="ai-chat-bubble assistant typing">Thinking...</div>
                            </div>
                        )}

                        <div ref={bottomRef} />
                    </div>

                    <form className="ai-chat-input-area" onSubmit={handleSendReply}>
                        <div className="ai-chat-input-pill">
                            <input
                                type="text"
                                className="ai-chat-input"
                                maxLength={MAX_INPUT_CHARS}
                                placeholder="Reply"
                                value={input}
                                onChange={(e) => setInput(e.target.value)}
                                disabled={loading}
                            />
                            <button
                                type="submit"
                                className={`ai-chat-send-btn${input.trim() && !loading ? ' ready' : ''}`}
                                disabled={!input.trim() || loading}
                                aria-label="Send reply"
                                title="Send reply"
                            >
                                <svg
                                    viewBox="0 0 24 24"
                                    width="18"
                                    height="18"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                >
                                    <polyline points="9 10 4 15 9 20" />
                                    <path d="M20 4v7a4 4 0 0 1-4 4H4" />
                                </svg>
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
}
