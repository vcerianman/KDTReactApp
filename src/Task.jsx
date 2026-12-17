import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import {
    useQuery,
    useMutation,
    useQueryClient
} from '@tanstack/react-query';
import './Task.css';
import NavBar from './NavBar';
import Notification from './Notification';
import TaskSkeleton from './TaskSkeleton';
import request from './api/Request';
import {
    getTaskPriorityClass,
    getPriorityTagClass,
    getProjectStatusClass,
    resolveUserAvatar,
    formatTaskDueDate
} from './utils';
import { useTheme } from './useTheme';
import useCurrentUser, { DEFAULT_AVATAR_URL } from './useCurrentUser';
import { sendTaskChangeNotification, sendMemberChangeNotification } from './api/notificationApi';
import ReloadButton, { useReloadTimeout } from './ReloadButton';

// Priority Sorting Weights: URGENT (1) -> HIGH (2) -> MEDIUM (3) -> LOW (4)
const PRIORITY_ORDER = {
    'URGENT': 1,
    'HIGH': 2,
    'MEDIUM': 3,
    'LOW': 4
};

function getPriorityRank(priority) {
    const p = (priority || '').toUpperCase();
    return PRIORITY_ORDER[p] || 5;
}

// Parse comma-separated usernames (stripping optional leading @)
function parseUsernameTokens(input) {
    return String(input || '')
        .split(',')
        .map(part => part.trim().replace(/^@+/, '').toLowerCase())
        .filter(Boolean);
}

// Append selected username cleanly to an existing comma-separated field
function appendUsernameToField(currentValue, usernameToAdd) {
    const clean = String(usernameToAdd || '').trim().replace(/^@+/, '');
    if (!clean) return currentValue || '';
    const trimmedCurrent = String(currentValue || '').trim();
    if (!trimmedCurrent) return clean;

    const existingTokens = parseUsernameTokens(trimmedCurrent);
    if (existingTokens.includes(clean.toLowerCase())) {
        return currentValue;
    }

    const withoutTrailingComma = trimmedCurrent.replace(/,\s*$/, '');
    return `${withoutTrailingComma}, ${clean}`;
}

// Normalize a task's due date / date range into YYYY-MM-DD for range comparison
function parseTaskDueDateKey(rawDate) {
    if (!rawDate) return null;
    const str = String(rawDate).trim();
    if (!str || str.toLowerCase() === 'dd/mm/yyyy' || str.toLowerCase() === 'no due date') {
        return null;
    }

    if (str.includes(' - ')) {
        const parts = str.split(' - ');
        return parseTaskDueDateKey(parts[parts.length - 1] || parts[0]);
    }

    const isoPrefixMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoPrefixMatch) {
        return `${isoPrefixMatch[1]}-${isoPrefixMatch[2]}-${isoPrefixMatch[3]}`;
    }

    const dmyMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (dmyMatch) {
        const dd = String(dmyMatch[1]).padStart(2, '0');
        const mm = String(dmyMatch[2]).padStart(2, '0');
        const yyyy = dmyMatch[3];
        return `${yyyy}-${mm}-${dd}`;
    }

    const parsed = new Date(str);
    if (!isNaN(parsed.getTime())) {
        const yyyy = parsed.getFullYear();
        const mm = String(parsed.getMonth() + 1).padStart(2, '0');
        const dd = String(parsed.getDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
    }

    return null;
}

// Check if a task matches the active Sort/Filter modal criteria
function doesTaskMatchSortFilter(task, sortFilter) {
    if (!sortFilter) return true;

    const assignerTokens = parseUsernameTokens(sortFilter.assigner);
    if (assignerTokens.length > 0) {
        const taskAssignerVals = [
            task.assigner,
            task.raw?.assigner,
            task.raw?.createdBy
        ]
            .flatMap(val => String(val || '').split(','))
            .map(v => v.trim().replace(/^@+/, '').toLowerCase())
            .filter(Boolean);

        const matchesAssigner = taskAssignerVals.some(val =>
            assignerTokens.some(tok => val === tok || val.includes(tok))
        );
        if (!matchesAssigner) return false;
    }

    const assigneeTokens = parseUsernameTokens(sortFilter.assignee);
    if (assigneeTokens.length > 0) {
        const taskAssigneeVals = [
            task.assignedTo,
            task.assignee,
            task.raw?.assignedTo,
            task.raw?.assignee
        ]
            .flatMap(val => String(val || '').split(','))
            .map(v => v.trim().replace(/^@+/, '').toLowerCase())
            .filter(Boolean);

        const matchesAssignee = taskAssigneeVals.some(val =>
            assigneeTokens.some(tok => val === tok || val.includes(tok))
        );
        if (!matchesAssignee) return false;
    }

    if (sortFilter.priority && sortFilter.priority !== 'ALL') {
        if ((task.priority || '').toUpperCase() !== sortFilter.priority.toUpperCase()) {
            return false;
        }
    }

    if (sortFilter.dueFrom || sortFilter.dueTo) {
        const taskDateKey = parseTaskDueDateKey(
            task.dueDate || task.dates || task.raw?.dueDate || task.raw?.due_date || task.raw?.deadline
        );
        if (!taskDateKey) return false;
        if (sortFilter.dueFrom && taskDateKey < sortFilter.dueFrom) return false;
        if (sortFilter.dueTo && taskDateKey > sortFilter.dueTo) return false;
    }

    return true;
}

// Header Section (Title, Search Bar & Sort Button)
function TasksHeader({ searchQuery, onSearchChange, isSortActive, onSortButtonClick }) {
    return (
        <div className="tasks-header-row">
            <h1 className="page-title">My Great Tasks</h1>
            <div className="tasks-header-controls">
                <div className="search-container tasks-search">
                    <svg className="search-icon" viewBox="0 0 24 24" width="14" height="14">
                        <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
                    </svg>
                    <input
                        type="text"
                        className="top-search-input"
                        id="taskSearchInput"
                        placeholder="Search tasks..."
                        value={searchQuery}
                        onChange={(e) => onSearchChange(e.target.value)}
                    />
                </div>
                <button
                    type="button"
                    className={`btn-tasks-sort${isSortActive ? ' active' : ''}`}
                    onClick={onSortButtonClick}
                    title={isSortActive ? 'Cancel sort' : 'Sort tasks'}
                    aria-label={isSortActive ? 'Cancel sort' : 'Sort tasks'}
                    aria-pressed={isSortActive}
                >
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                        <path d="M3 18h6v-2H3v2zM3 6v2h18V6H3zm0 7h12v-2H3v2z" />
                    </svg>
                </button>
            </div>
        </div>
    );
}

// Definition of the 4 Kanban columns
const COLUMNS_DEF = [
    {
        key: 'TODO',
        title: 'TODO',
        borderClass: 'col-todo',
        statusValue: 'TODO',
        matcher: (status) => {
            const s = (status || '').toUpperCase();
            return s === 'TODO' || s === 'TO_DO' || s === 'PLANNING' || s === 'BACKLOG';
        }
    },
    {
        key: 'IN_PROGRESS',
        title: 'IN PROGRESS',
        borderClass: 'col-in-progress',
        statusValue: 'IN_PROGRESS',
        matcher: (status) => {
            const s = (status || '').toUpperCase();
            return s === 'IN_PROGRESS' || s === 'IN PROGRESS' || s === 'DOING' || s === 'IN_REVIEW' || s === 'ON_HOLD';
        }
    },
    {
        key: 'COMPLETED',
        title: 'COMPLETED',
        borderClass: 'col-completed',
        statusValue: 'DONE',
        matcher: (status) => {
            const s = (status || '').toUpperCase();
            return s === 'COMPLETED' || s === 'DONE' || s === 'FINISHED';
        }
    },
    {
        key: 'CANCELLED',
        title: 'CANCELLED',
        borderClass: 'col-cancelled',
        statusValue: 'CANCELLED',
        matcher: (status) => {
            const s = (status || '').toUpperCase();
            return s === 'CANCELLED' || s === 'CANCELED' || s === 'ARCHIVED';
        }
    }
];

// Helper to reorder tasks in a project when dropped into a column at a specific index
function reorderTasks({ allTasks, draggedTaskId, targetColumnKey, targetIndex, newStatus, columnsDef = COLUMNS_DEF }) {
    const draggedTask = allTasks.find(t => String(t.id) === String(draggedTaskId));
    if (!draggedTask) return allTasks;

    const updatedDraggedTask = {
        ...draggedTask,
        status: newStatus
    };

    const targetColDef = columnsDef.find(c => c.key === targetColumnKey);
    if (!targetColDef) return allTasks;

    // Remaining tasks in allTasks excluding the dragged task
    const remainingTasks = allTasks.filter(t => String(t.id) !== String(draggedTaskId));

    // Tasks currently matching the target column in remainingTasks
    const targetColTasks = remainingTasks.filter(t => targetColDef.matcher(t.status));

    // Insert updatedDraggedTask at targetIndex among targetColTasks
    const newTargetColTasks = [...targetColTasks];
    const safeIndex = Math.max(0, Math.min(targetIndex, newTargetColTasks.length));
    newTargetColTasks.splice(safeIndex, 0, updatedDraggedTask);

    // Reconstruct allTasks: for the target column, insert newTargetColTasks in place
    const result = [];
    columnsDef.forEach(col => {
        if (col.key === targetColumnKey) {
            result.push(...newTargetColTasks);
        } else {
            result.push(...remainingTasks.filter(t => col.matcher(t.status)));
        }
    });

    // Append any tasks that did not match any of the standard 4 columns (edge cases)
    const processedIds = new Set(result.map(t => String(t.id)));
    remainingTasks.forEach(t => {
        if (!processedIds.has(String(t.id))) {
            result.push(t);
        }
    });

    return result;
}

// Single Task Card Component (Draggable)
function TaskCard({
    task,
    onTaskAction,
    onTaskClick,
    onDragStart,
    onDragEnd,
    onDragOverTask,
    isDragging
}) {
    const priorityClass = getTaskPriorityClass(task.priority);
    const tagClass = getPriorityTagClass(task.priority);
    const taskDescription = task.desc || task.description || '';
    const isDraggingRef = useRef(false);

    return (
        <div
            className={`task-card ${priorityClass}${isDragging ? ' is-dragging' : ''}`}
            data-task-id={task.id}
            draggable={true}
            onDragStart={(e) => {
                isDraggingRef.current = true;
                onDragStart && onDragStart(e, task);
            }}
            onDragEnd={(e) => {
                onDragEnd && onDragEnd(e, task);
                setTimeout(() => {
                    isDraggingRef.current = false;
                }, 80);
            }}
            onDragOver={(e) => {
                onDragOverTask && onDragOverTask(e);
            }}
            onClick={() => {
                if (isDraggingRef.current) return;
                onTaskClick && onTaskClick(task);
            }}
        >
            <div className="task-main-content">
                <div className="task-title-row">
                    <span className="task-title">{task.title}</span>
                    <span className={`task-priority-tag ${tagClass}`}>{task.priority}</span>
                    <span className="task-assigner-pill">
                        {task.assigner}
                    </span>
                </div>
                {taskDescription && (
                    <div className="task-desc-row" title={taskDescription}>
                        {taskDescription}
                    </div>
                )}
                <div className="task-dates-row">
                    <span>{task.dates}</span>
                </div>
            </div>

        </div>
    );
}

// Single Status Column Component with Drag-and-Drop and Insertion Placeholder
function StatusColumnCard({
    columnKey,
    title,
    borderClass,
    tasks,
    onTaskAction,
    onTaskClick,
    draggedTask,
    draggedCardHeight,
    dragOverInfo,
    onDragStartTask,
    onDragEndTask,
    onDragOverColumn,
    onDragOverTask,
    onDropColumn
}) {
    const isTargetColumn = dragOverInfo?.columnKey === columnKey;
    const dropIndex = isTargetColumn ? dragOverInfo.index : null;

    // Filter out the dragged card from visible list so it's replaced by the outline placeholder
    const visibleTasks = draggedTask ? tasks.filter(t => String(t.id) !== String(draggedTask.id)) : tasks;

    return (
        <div
            className={`status-column-card ${borderClass}${isTargetColumn ? ' is-drag-over' : ''}`}
            onDragOver={(e) => onDragOverColumn(e, columnKey, visibleTasks)}
            onDrop={(e) => onDropColumn(e, columnKey)}
        >
            <div className="column-header">
                <h2 className="column-title">
                    {title}
                    <span className="column-count-badge">{tasks.length}</span>
                </h2>
            </div>
            <div
                className="column-tasks-scroll"
                onDragOver={(e) => onDragOverColumn(e, columnKey, visibleTasks)}
                onDrop={(e) => onDropColumn(e, columnKey)}
            >
                {visibleTasks.length > 0 ? (
                    <React.Fragment>
                        {visibleTasks.map((task, idx) => (
                            <React.Fragment key={task.id}>
                                {isTargetColumn && dropIndex === idx && (
                                    <div
                                        className="task-drop-placeholder"
                                        style={{ height: draggedCardHeight ? `${draggedCardHeight}px` : undefined }}
                                    />
                                )}
                                <TaskCard
                                    task={task}
                                    onTaskAction={onTaskAction}
                                    onTaskClick={onTaskClick}
                                    onDragStart={(e) => onDragStartTask(e, task)}
                                    onDragEnd={onDragEndTask}
                                    onDragOverTask={(e) => onDragOverTask(e, columnKey, idx)}
                                    isDragging={draggedTask && String(draggedTask.id) === String(task.id)}
                                />
                            </React.Fragment>
                        ))}
                        {isTargetColumn && dropIndex !== null && dropIndex >= visibleTasks.length && (
                            <div
                                className="task-drop-placeholder"
                                style={{ height: draggedCardHeight ? `${draggedCardHeight}px` : undefined }}
                            />
                        )}
                    </React.Fragment>
                ) : (
                    <React.Fragment>
                        {isTargetColumn ? (
                            <div
                                className="task-drop-placeholder"
                                style={{ height: draggedCardHeight ? `${draggedCardHeight}px` : undefined }}
                            />
                        ) : (
                            <div className="column-empty-state">
                                <span>No tasks in {title.toLowerCase()}</span>
                            </div>
                        )}
                    </React.Fragment>
                )}
            </div>
        </div>
    );
}

// 4 Columns Kanban Board with Drag & Drop Insertion
function KanbanBoard({ currentProject, searchQuery, activeSortFilter, onTaskAction, onTaskClick, onTaskDrop }) {
    const query = searchQuery.toLowerCase().trim();

    // Drag and drop state
    const [draggedTask, setDraggedTask] = useState(null);
    const [draggedCardHeight, setDraggedCardHeight] = useState(80);
    const [dragOverInfo, setDragOverInfo] = useState(null); // { columnKey, index }

    // Filter tasks by live search query and active sort filter
    const projectTasks = currentProject ? currentProject.tasks || [] : [];
    const filteredTasks = projectTasks.filter(task => {
        if (!doesTaskMatchSortFilter(task, activeSortFilter)) return false;
        if (!query) return true;
        const searchCorpus = `${task.title} ${task.priority} ${task.assigner} ${task.assignedTo || ''} ${task.status} ${task.dates}`.toLowerCase();
        return searchCorpus.includes(query);
    });

    const handleDragStartTask = (e, task) => {
        const height = e.currentTarget.offsetHeight || 80;
        setDraggedCardHeight(height);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(task.id));

        // Use setTimeout so the browser captures the full drag ghost before state hides the original
        setTimeout(() => {
            setDraggedTask(task);
        }, 0);
    };

    const handleDragEndTask = () => {
        setDraggedTask(null);
        setDragOverInfo(null);
    };

    const handleDragOverTask = (e, colKey, idx) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        const insertIndex = e.clientY < midY ? idx : idx + 1;
        setDragOverInfo(prev => {
            if (prev?.columnKey === colKey && prev?.index === insertIndex) return prev;
            return { columnKey: colKey, index: insertIndex };
        });
    };

    const handleDragOverColumn = (e, colKey, visibleTasks) => {
        e.preventDefault();
        if (visibleTasks.length === 0) {
            setDragOverInfo(prev => {
                if (prev?.columnKey === colKey && prev?.index === 0) return prev;
                return { columnKey: colKey, index: 0 };
            });
            return;
        }

        const container = e.currentTarget.classList.contains('column-tasks-scroll')
            ? e.currentTarget
            : e.currentTarget.querySelector('.column-tasks-scroll');

        if (container) {
            const cards = container.querySelectorAll('.task-card');
            if (cards.length > 0) {
                const firstCardRect = cards[0].getBoundingClientRect();
                if (e.clientY < firstCardRect.top) {
                    setDragOverInfo(prev => {
                        if (prev?.columnKey === colKey && prev?.index === 0) return prev;
                        return { columnKey: colKey, index: 0 };
                    });
                    return;
                }
                const lastCardRect = cards[cards.length - 1].getBoundingClientRect();
                if (e.clientY > lastCardRect.bottom) {
                    setDragOverInfo(prev => {
                        if (prev?.columnKey === colKey && prev?.index === visibleTasks.length) return prev;
                        return { columnKey: colKey, index: visibleTasks.length };
                    });
                    return;
                }
            }
        }
    };

    const handleDropColumn = (e, targetColumnKey) => {
        e.preventDefault();
        e.stopPropagation();
        if (!draggedTask) return;

        const targetIndex = dragOverInfo?.index ?? 0;
        if (onTaskDrop) {
            onTaskDrop({
                taskId: draggedTask.id,
                targetColumnKey,
                targetIndex
            });
        }

        setDraggedTask(null);
        setDragOverInfo(null);
    };

    return (
        <div
            className="kanban-board-scroll-container"
            id="kanbanBoardScrollWrapper"
            onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) {
                    setDragOverInfo(null);
                }
            }}
        >
            <div className="kanban-board-track">
                {COLUMNS_DEF.map(col => {
                    const colTasks = filteredTasks.filter(task => col.matcher(task.status));

                    return (
                        <StatusColumnCard
                            key={col.key}
                            columnKey={col.key}
                            title={col.title}
                            borderClass={col.borderClass}
                            tasks={colTasks}
                            onTaskAction={onTaskAction}
                            onTaskClick={onTaskClick}
                            draggedTask={draggedTask}
                            draggedCardHeight={draggedCardHeight}
                            dragOverInfo={dragOverInfo}
                            onDragStartTask={handleDragStartTask}
                            onDragEndTask={handleDragEndTask}
                            onDragOverColumn={handleDragOverColumn}
                            onDragOverTask={handleDragOverTask}
                            onDropColumn={handleDropColumn}
                        />
                    );
                })}
            </div>
        </div>
    );
}

// Current Project Card & Switch Buttons
function CurrentProjectSection({ currentProject, onPrevProject, onNextProject, onOpenProjectUsers }) {
    if (!currentProject) return null;
    const statusClass = getProjectStatusClass(currentProject.status);

    const projectUsers = currentProject.users && currentProject.users.length > 0
        ? currentProject.users
        : [
            { id: '0', fullname: '(no one)', username: 'N/A', image: DEFAULT_AVATAR_URL }
        ];

    const displayedUsers = projectUsers.slice(0, 4);
    const extraCount = Math.max(0, projectUsers.length - 4);
    const userNamesString = projectUsers.map(u => u.fullname || u.name || u.username).join(', ');

    return (
        <div className="project-switch-container">
            {/* Current Project Card */}
            <div className={`current-project-card ${statusClass}`} data-project-id={currentProject.id}>
                {/* Left side: Project Title & Desc */}
                <div className="project-card-left">
                    <h2 className="project-title-header">
                        {currentProject.title} <span className="project-id-sub">(id:{currentProject.id})</span>
                    </h2>
                    <p className="project-card-desc">{currentProject.desc}</p>
                </div>

                {/* Middle Column: Involved Users */}
                <div className="project-card-middle">
                    <div className="project-users-header-row">
                        <span className="project-users-names-text" title={`Users: ${userNamesString}`}>
                            Users: {userNamesString}
                        </span>
                        <button
                            type="button"
                            className="btn-project-info-circle"
                            title="View all involved project users"
                            aria-label="View all involved project users"
                            onClick={() => onOpenProjectUsers(projectUsers, currentProject.title)}
                        >
                            <svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor">
                                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z" />
                            </svg>
                        </button>
                    </div>
                    <div className="project-users-avatars-row">
                        {displayedUsers.map((u, idx) => (
                            <img
                                key={u.id || idx}
                                src={resolveUserAvatar(u)}
                                alt={u.fullname || u.username}
                                className="project-user-avatar-thumb"
                                title={`${u.fullname || u.username} (@${u.username})`}
                                onError={(e) => {
                                    e.target.onerror = null;
                                    e.target.src = DEFAULT_AVATAR_URL;
                                }}
                            />
                        ))}
                        {extraCount > 0 && (
                            <span className="project-users-extra-badge">+{extraCount}</span>
                        )}
                    </div>
                </div>

                {/* Right side: Status & Owner */}
                <div className="project-card-right">
                    <div className="project-status-label">Status: {currentProject.status}</div>
                    <div className="project-owner-label">
                        owner: @{currentProject.owner || 'KDT'}
                    </div>
                </div>
            </div>

            {/* Switch Projects Navigation Buttons */}
            <div className="project-nav-buttons">
                <button
                    className="btn-nav-project"
                    onClick={onPrevProject}
                    title="Previous Project"
                    aria-label="Previous Project"
                >
                    <svg viewBox="0 0 24 24" width="22" height="22">
                        <path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z" />
                    </svg>
                </button>
                <button
                    className="btn-nav-project"
                    onClick={onNextProject}
                    title="Next Project"
                    aria-label="Next Project"
                >
                    <svg viewBox="0 0 24 24" width="22" height="22">
                        <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
                    </svg>
                </button>
            </div>
        </div>
    );
}

// Helper to format dates into YYYY-MM-DD for <input type="date">
function toInputDateString(val) {
    if (!val) return '';
    const str = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    if (str.includes('T')) return str.split('T')[0];
    try {
        const d = new Date(str);
        if (!isNaN(d.getTime())) {
            const yyyy = d.getFullYear();
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            const dd = String(d.getDate()).padStart(2, '0');
            return `${yyyy}-${mm}-${dd}`;
        }
    } catch (e) {
        // fallback
    }
    return '';
}

// Assignee / Assigner User Picker Modal (reusable, matches CreateTasks UserSelectModal)
function AssigneeSelectModal({
    isOpen,
    onClose,
    users,
    loading = false,
    title = 'Select Assignee',
    onSelectUser
}) {
    const [searchQuery, setSearchQuery] = useState('');

    useEffect(() => {
        if (isOpen) {
            setSearchQuery('');
        }
    }, [isOpen]);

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

    const filteredUsers = (users || []).filter((u) => {
        if (!searchQuery) return true;
        const q = searchQuery.toLowerCase();
        return (
            (u.fullname && u.fullname.toLowerCase().includes(q)) ||
            (u.username && u.username.toLowerCase().includes(q))
        );
    });

    return (
        <div className="members-modal-overlay assignee-modal-overlay" onClick={onClose}>
            <div className="members-modal-card" onClick={(e) => e.stopPropagation()}>
                <div className="members-modal-header">
                    <h3 className="members-modal-title">{title}</h3>
                    <div className="members-header-right">
                        <div className="members-search-box">
                            <svg className="members-search-icon" viewBox="0 0 24 24">
                                <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
                            </svg>
                            <input
                                type="text"
                                className="members-search-input"
                                placeholder="Search users..."
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                autoFocus
                            />
                        </div>
                        <button type="button" className="btn-modal-close" onClick={onClose} aria-label="Close">
                            &times;
                        </button>
                    </div>
                </div>

                <div className="members-list-scroll">
                    {loading ? (
                        <div className="members-empty-text">Loading users...</div>
                    ) : filteredUsers.length > 0 ? (
                        filteredUsers.map((u) => (
                            <div
                                key={u.id}
                                className="member-item-row"
                                style={{ cursor: 'pointer' }}
                                onClick={() => onSelectUser(u)}
                                title={`Select @${u.username || u.fullname}`}
                            >
                                <img
                                    src={resolveUserAvatar(u)}
                                    alt={u.fullname || u.username}
                                    className="member-avatar-img"
                                    onError={(e) => {
                                        e.target.onerror = null;
                                        e.target.src = DEFAULT_AVATAR_URL;
                                    }}
                                />
                                <div className="member-info-text">
                                    <span className="member-fullname">{u.fullname}</span>
                                    <span className="member-username">@{u.username}</span>
                                </div>
                                <button
                                    type="button"
                                    className="btn-select-member"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onSelectUser(u);
                                    }}
                                >
                                    Select
                                </button>
                            </div>
                        ))
                    ) : (
                        <div className="members-empty-text">No users found...</div>
                    )}
                </div>
            </div>
        </div>
    );
}

// Sort Tasks Modal Component
function SortTasksModal({
    isOpen,
    onClose,
    onApplySort,
    users,
    loadingUsers,
    onEnsureUsersLoaded
}) {
    const [assigner, setAssigner] = useState('');
    const [assignee, setAssignee] = useState('');
    const [priority, setPriority] = useState('ALL');
    const [dueFrom, setDueFrom] = useState('');
    const [dueTo, setDueTo] = useState('');
    const [userLookupField, setUserLookupField] = useState(null); // 'assigner' | 'assignee' | null

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && isOpen) {
                if (userLookupField) {
                    setUserLookupField(null);
                } else {
                    onClose();
                }
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen, onClose, userLookupField]);

    if (!isOpen) return null;

    const handleOpenLookup = (field) => {
        setUserLookupField(field);
        if (onEnsureUsersLoaded) {
            onEnsureUsersLoaded();
        }
    };

    const handleSelectUser = (user) => {
        const pickedUsername = user.username || user.fullname || '';
        if (userLookupField === 'assigner') {
            setAssigner(prev => appendUsernameToField(prev, pickedUsername));
        } else if (userLookupField === 'assignee') {
            setAssignee(prev => appendUsernameToField(prev, pickedUsername));
        }
        setUserLookupField(null);
    };

    const handleSubmit = (e) => {
        e.preventDefault();
        onApplySort({
            assigner: assigner.trim(),
            assignee: assignee.trim(),
            priority,
            dueFrom,
            dueTo
        });
    };

    return (
        <React.Fragment>
            <div
                className="members-modal-overlay"
                id="sortModalOverlay"
                onClick={(e) => {
                    if (e.target.id === 'sortModalOverlay') {
                        onClose();
                    }
                }}
            >
                <div className="sort-modal-card" onClick={(e) => e.stopPropagation()}>
                    <div className="task-modal-header">
                        <h2 className="task-modal-title">Sort by</h2>
                        <button
                            type="button"
                            className="task-modal-close-btn"
                            aria-label="Close"
                            onClick={onClose}
                        >
                            <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinecap="round" strokeLinejoin="round">
                                <line x1="18" y1="6" x2="6" y2="18" />
                                <line x1="6" y1="6" x2="18" y2="18" />
                            </svg>
                        </button>
                    </div>

                    <hr className="task-modal-divider" />

                    <form onSubmit={handleSubmit}>
                        <div className="sort-modal-body">
                            {/* Assigner */}
                            <div className="sort-modal-field-group">
                                <label htmlFor="sortAssignerInput" className="sort-modal-field-label">Assigner:</label>
                                <div className="task-modal-input-with-button">
                                    <input
                                        type="text"
                                        id="sortAssignerInput"
                                        className="task-modal-input"
                                        placeholder="Username (@KDT,...)"
                                        value={assigner}
                                        onChange={(e) => setAssigner(e.target.value)}
                                    />
                                    <button
                                        type="button"
                                        className="btn-search-user task-modal-search-btn"
                                        onClick={() => handleOpenLookup('assigner')}
                                        title="Search and select assigner"
                                        aria-label="Search and select assigner"
                                    >
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                                            <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
                                        </svg>
                                    </button>
                                </div>
                            </div>

                            {/* Assignee */}
                            <div className="sort-modal-field-group">
                                <label htmlFor="sortAssigneeInput" className="sort-modal-field-label">Assignee:</label>
                                <div className="task-modal-input-with-button">
                                    <input
                                        type="text"
                                        id="sortAssigneeInput"
                                        className="task-modal-input"
                                        placeholder="Username (@Khang,...)"
                                        value={assignee}
                                        onChange={(e) => setAssignee(e.target.value)}
                                    />
                                    <button
                                        type="button"
                                        className="btn-search-user task-modal-search-btn"
                                        onClick={() => handleOpenLookup('assignee')}
                                        title="Search and select assignee"
                                        aria-label="Search and select assignee"
                                    >
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                                            <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
                                        </svg>
                                    </button>
                                </div>
                            </div>

                            {/* Priority */}
                            <div className="sort-modal-field-group">
                                <label htmlFor="sortPrioritySelect" className="sort-modal-field-label">Priority:</label>
                                <select
                                    id="sortPrioritySelect"
                                    className="task-modal-select"
                                    value={priority}
                                    onChange={(e) => setPriority(e.target.value)}
                                >
                                    <option value="ALL">ALL</option>
                                    <option value="URGENT">URGENT</option>
                                    <option value="HIGH">HIGH</option>
                                    <option value="MEDIUM">MEDIUM</option>
                                    <option value="LOW">LOW</option>
                                </select>
                            </div>

                            {/* Due Date (2 timeframes) */}
                            <div className="sort-modal-field-group">
                                <span className="sort-modal-field-label">Due Date:</span>
                                <div className="task-modal-form-row">
                                    <div className="task-modal-form-col">
                                        <label htmlFor="sortDueFromInput" className="sort-modal-sublabel">From:</label>
                                        <input
                                            type="date"
                                            id="sortDueFromInput"
                                            className="task-modal-input"
                                            value={dueFrom}
                                            onChange={(e) => setDueFrom(e.target.value)}
                                        />
                                    </div>
                                    <div className="task-modal-form-col">
                                        <label htmlFor="sortDueToInput" className="sort-modal-sublabel">To:</label>
                                        <input
                                            type="date"
                                            id="sortDueToInput"
                                            className="task-modal-input"
                                            value={dueTo}
                                            onChange={(e) => setDueTo(e.target.value)}
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="sort-modal-footer">
                            <button
                                type="button"
                                className="btn-sort-cancel"
                                onClick={onClose}
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="btn-sort-apply"
                            >
                                Sort
                            </button>
                        </div>
                    </form>
                </div>
            </div>

            {Boolean(userLookupField) && (
                <AssigneeSelectModal
                    isOpen={Boolean(userLookupField)}
                    onClose={() => setUserLookupField(null)}
                    users={users}
                    loading={loadingUsers}
                    title={userLookupField === 'assigner' ? 'Select Assigner' : 'Select Assignee'}
                    onSelectUser={handleSelectUser}
                />
            )}
        </React.Fragment>
    );
}

// Task Detail Prompt Modal Component (with Edit Mode & Save Tick Button)
function TaskDetailModal({ task, onClose, onTaskUpdated, users = [], currentUser, onShowToast }) {
    const [isEditing, setIsEditing] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [isUserPickerOpen, setIsUserPickerOpen] = useState(false);

    // Form state
    const [editTitle, setEditTitle] = useState('');
    const [editDesc, setEditDesc] = useState('');
    const [editAssignee, setEditAssignee] = useState('');
    const [editAssigner, setEditAssigner] = useState('');
    const [editPriority, setEditPriority] = useState('MEDIUM');
    const [editDueDate, setEditDueDate] = useState('');

    useEffect(() => {
        if (task) {
            setIsEditing(false);
            setEditTitle(task.title || '');
            setEditDesc(task.desc || task.description || '');
            setEditAssignee(task.assignedTo || task.assignee || '');
            setEditAssigner(task.assigner || currentUser?.username || 'KDT');
            setEditPriority((task.priority || 'MEDIUM').toUpperCase());
            setEditDueDate(toInputDateString(task.dueDate || task.dates));
        }
    }, [task, currentUser]);

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                if (isUserPickerOpen) {
                    setIsUserPickerOpen(false);
                } else if (isEditing) {
                    setIsEditing(false);
                } else {
                    onClose();
                }
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [onClose, isEditing, isUserPickerOpen]);

    if (!task) return null;

    const tagClass = getPriorityTagClass(task.priority);
    const assignedUser = task.assignedTo || task.assignee || task.assigner || 'Unassigned';
    const dueDateDisplay = formatTaskDueDate(task.dueDate || task.dates);
    const description = task.desc || task.description || 'Task Description...';

    const handleSave = async (e) => {
        if (e) e.preventDefault();
        if (!editTitle.trim()) {
            if (onShowToast) onShowToast('Task title cannot be empty!', 'error');
            return;
        }

        setIsSaving(true);
        const payload = {
            title: editTitle.trim(),
            description: editDesc.trim(),
            desc: editDesc.trim(),
            priority: editPriority,
            assignee: editAssignee.trim(),
            assignedTo: editAssignee.trim(),
            assigner: editAssigner.trim(),
            dueDate: editDueDate
        };

        try {
            let updatedRes = null;
            try {
                updatedRes = await request.put(`/api/tasks/${task.id}`, payload);
            } catch (pErr) {
                try {
                    updatedRes = await request.patch(`/api/tasks/${task.id}`, payload);
                } catch (patchErr) {
                    throw pErr || patchErr;
                }
            }

            const updatedTask = {
                ...task,
                title: payload.title,
                desc: payload.description,
                description: payload.description,
                priority: payload.priority,
                assignee: payload.assignee,
                assignedTo: payload.assignee,
                assigner: payload.assigner,
                dueDate: payload.dueDate || task.dueDate,
                dates: payload.dueDate || task.dates,
                raw: {
                    ...(task.raw || {}),
                    ...(updatedRes?.data || updatedRes || {}),
                    ...payload
                }
            };

            if (onTaskUpdated) {
                onTaskUpdated(updatedTask);
            }

            if (onShowToast) {
                onShowToast('Task updated successfully!', 'success');
            }

            setIsEditing(false);
        } catch (err) {
            console.error(`Failed to update task ${task.id}:`, err);
            const errMsg = err?.response?.data?.message || err?.message || 'Failed to update task. Please try again.';
            if (onShowToast) {
                onShowToast(errMsg, 'error');
            }
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <React.Fragment>
            <div
                className="members-modal-overlay task-modal-overlay"
                id="taskModalOverlay"
                onClick={(e) => {
                    if (e.target.id === 'taskModalOverlay') {
                        onClose();
                    }
                }}
            >
                <div className="members-modal-card task-detail-modal-card">
                    {/* Header */}
                    <div className="task-modal-header">
                        {!isEditing ? (
                            <React.Fragment>
                                <div className="task-modal-title-group">
                                    <h2 className="task-modal-title">{task.title || 'Task Name'}</h2>
                                    <span className={`task-priority-tag ${tagClass}`}>{task.priority || 'MEDIUM'}</span>
                                    <span className="task-assigner-pill">{task.assigner || 'KDT'}</span>
                                </div>
                                <div className="task-modal-header-actions">
                                    <button
                                        type="button"
                                        className="task-modal-edit-btn"
                                        title="Edit Task"
                                        aria-label="Edit Task"
                                        onClick={() => setIsEditing(true)}
                                    >
                                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                                        </svg>
                                    </button>
                                    <button
                                        type="button"
                                        className="task-modal-close-btn"
                                        aria-label="Close"
                                        onClick={onClose}
                                    >
                                        <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinecap="round" strokeLinejoin="round">
                                            <line x1="18" y1="6" x2="6" y2="18" />
                                            <line x1="6" y1="6" x2="18" y2="18" />
                                        </svg>
                                    </button>
                                </div>
                            </React.Fragment>
                        ) : (
                            <React.Fragment>
                                <input
                                    type="text"
                                    className="task-modal-title-input"
                                    value={editTitle}
                                    onChange={(e) => setEditTitle(e.target.value)}
                                    placeholder="Task title..."
                                    required
                                    autoFocus
                                />
                                <div className="task-modal-header-actions">
                                    <button
                                        type="button"
                                        className="task-modal-save-btn"
                                        title="Save Task"
                                        aria-label="Save Task"
                                        disabled={isSaving}
                                        onClick={handleSave}
                                    >
                                        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                            <polyline points="20 6 9 17 4 12" />
                                        </svg>
                                    </button>
                                    <button
                                        type="button"
                                        className="task-modal-close-btn"
                                        aria-label="Close"
                                        onClick={() => setIsEditing(false)}
                                    >
                                        <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinecap="round" strokeLinejoin="round">
                                            <line x1="18" y1="6" x2="6" y2="18" />
                                            <line x1="6" y1="6" x2="18" y2="18" />
                                        </svg>
                                    </button>
                                </div>
                            </React.Fragment>
                        )}
                    </div>

                    {!isEditing && <hr className="task-modal-divider" />}

                    {/* Content: Normal View vs Edit View */}
                    {!isEditing ? (
                        <React.Fragment>
                            <div className="task-modal-body">
                                <p className="task-modal-desc">{description}</p>
                            </div>
                            <div className="task-modal-footer">
                                <span className="task-modal-assigned">Assigned to: {assignedUser}</span>
                                <span className="task-modal-due">Due: {dueDateDisplay}</span>
                            </div>
                        </React.Fragment>
                    ) : (
                        <div className="task-modal-edit-body">
                            {/* Task Description */}
                            <div className="task-modal-form-group">
                                <label className="task-modal-form-label">Description:</label>
                                <textarea
                                    className="task-modal-textarea"
                                    rows={4}
                                    value={editDesc}
                                    onChange={(e) => setEditDesc(e.target.value)}
                                    placeholder="Brief description of the task..."
                                />
                            </div>

                            {/* Assignee & Assigner Row (from CreateTasks.jsx) */}
                            <div className="task-modal-form-row">
                                <div className="task-modal-form-col">
                                    <label className="task-modal-form-label">Assignee:</label>
                                    <div className="task-modal-input-with-button">
                                        <input
                                            type="text"
                                            className="task-modal-input"
                                            placeholder="Assignee username (e.g. KDT)..."
                                            value={editAssignee}
                                            onChange={(e) => setEditAssignee(e.target.value)}
                                        />
                                        <button
                                            type="button"
                                            className="task-modal-search-btn"
                                            onClick={() => setIsUserPickerOpen(true)}
                                            title="Search and select user"
                                            aria-label="Search and select user"
                                        >
                                            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                                                <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 11.99 14 9.5 14z" />
                                            </svg>
                                        </button>
                                    </div>
                                </div>

                                <div className="task-modal-form-col">
                                    <label className="task-modal-form-label">Assigner:</label>
                                    <input
                                        type="text"
                                        className="task-modal-input task-modal-input-readonly"
                                        value={editAssigner}
                                        readOnly
                                        tabIndex={-1}
                                        title="Assigner cannot be changed"
                                    />
                                </div>
                            </div>

                            {/* Priority & Due Date Row (from CreateTasks.jsx) */}
                            <div className="task-modal-form-row">
                                <div className="task-modal-form-col">
                                    <label className="task-modal-form-label">Priority:</label>
                                    <select
                                        className="task-modal-select"
                                        value={editPriority}
                                        onChange={(e) => setEditPriority(e.target.value)}
                                    >
                                        <option value="URGENT">URGENT</option>
                                        <option value="HIGH">HIGH</option>
                                        <option value="MEDIUM">MEDIUM</option>
                                        <option value="LOW">LOW</option>
                                    </select>
                                </div>

                                <div className="task-modal-form-col">
                                    <label className="task-modal-form-label">Due Date:</label>
                                    <input
                                        type="date"
                                        className="task-modal-input"
                                        value={editDueDate}
                                        onChange={(e) => setEditDueDate(e.target.value)}
                                    />
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Assignee Picker Modal */}
            {isUserPickerOpen && (
                <AssigneeSelectModal
                    isOpen={isUserPickerOpen}
                    onClose={() => setIsUserPickerOpen(false)}
                    users={users}
                    onSelectUser={(u) => {
                        setEditAssignee(u.username || u.fullname || '');
                        setIsUserPickerOpen(false);
                    }}
                />
            )}
        </React.Fragment>
    );
}

// Global & Project Users Prompt Modal Component
function GlobalUsersModal({
    isOpen,
    onClose,
    users,
    loading,
    title = "Edit Members",
    projectUserIds = [],
    isEditMode = false,
    onToggleMember,
    actionLoadingId = null,
    projectOwner = ''
}) {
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

    const ownerName = typeof projectOwner === 'object' && projectOwner !== null
        ? (projectOwner.username || projectOwner.id || projectOwner.name || projectOwner.fullname || '')
        : String(projectOwner || '');

    const isOwner = (u) => {
        if (!ownerName) return false;
        const o = ownerName.toLowerCase().trim();
        return (
            (u.username && u.username.toLowerCase().trim() === o) ||
            (u.fullname && u.fullname.toLowerCase().trim() === o) ||
            (u.name && u.name.toLowerCase().trim() === o) ||
            (u.id && String(u.id).toLowerCase().trim() === o)
        );
    };

    const filteredUsers = [...(users || [])]
        .filter(u => {
            // Exclude project owner from the list in edit mode
            if (isEditMode && isOwner(u)) {
                return false;
            }
            const query = searchQuery.toLowerCase().trim();
            if (!query) return true;
            const full = `${u.fullname || ''} ${u.username || ''}`.toLowerCase();
            return full.includes(query);
        })
        .sort((a, b) => {
            if (!isEditMode) return 0;
            const aIn = projectUserIds.includes(String(a.id));
            const bIn = projectUserIds.includes(String(b.id));
            if (aIn && !bIn) return -1;
            if (!aIn && bIn) return 1;
            return 0;
        });

    return (
        <div
            className="members-modal-overlay"
            id="membersModalOverlay"
            onClick={(e) => {
                if (e.target.id === 'membersModalOverlay') {
                    onClose();
                }
            }}
        >
            <div className="members-modal-card">
                <div className="members-modal-header">
                    <h3 className="members-modal-title">{title}</h3>
                    <div className="members-header-right">
                        <div className="members-search-box">
                            <svg className="members-search-icon" viewBox="0 0 24 24">
                                <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
                            </svg>
                            <input
                                type="text"
                                className="members-search-input"
                                placeholder="search"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                autoFocus
                            />
                        </div>
                        <button
                            type="button"
                            className="members-modal-close-btn"
                            aria-label="Close"
                            onClick={onClose}
                        >
                            &times;
                        </button>
                    </div>
                </div>

                <div className="members-list-scroll">
                    {loading ? (
                        <div className="members-empty-text">Loading users...</div>
                    ) : filteredUsers.length > 0 ? (
                        filteredUsers.map(u => {
                            const isInProject = projectUserIds.includes(String(u.id));
                            const isActionLoading = actionLoadingId === String(u.id);

                            return (
                                <div key={u.id} className="member-item-row">
                                    <img
                                        src={resolveUserAvatar(u)}
                                        alt={u.fullname}
                                        className="member-avatar-img"
                                        onError={(e) => {
                                            e.target.onerror = null;
                                            e.target.src = DEFAULT_AVATAR_URL;
                                        }}
                                    />
                                    <div className="member-info-text">
                                        <span className="member-fullname">{u.fullname}</span>
                                        <span className="member-username">@{u.username}</span>
                                    </div>
                                    {isEditMode && (
                                        <div className="member-actions-wrapper">
                                            {isInProject ? (
                                                <button
                                                    type="button"
                                                    className="btn-member-action remove-btn"
                                                    title={`Remove ${u.fullname || u.username} from project`}
                                                    aria-label={`Remove ${u.fullname || u.username} from project`}
                                                    disabled={isActionLoading}
                                                    onClick={() => onToggleMember(u, true)}
                                                >
                                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                                                        <path d="M19 13H5v-2h14v2z" />
                                                    </svg>
                                                </button>
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="btn-member-action add-btn"
                                                    title={`Add ${u.fullname || u.username} to project`}
                                                    aria-label={`Add ${u.fullname || u.username} to project`}
                                                    disabled={isActionLoading}
                                                    onClick={() => onToggleMember(u, false)}
                                                >
                                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                                                        <path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z" />
                                                    </svg>
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })
                    ) : (
                        <div className="members-empty-text">No users found...</div>
                    )}
                </div>
            </div>
        </div>
    );
}

// Helper to parse a project's startDate and dueDate into YYYY-MM-DD strings
function parseProjectStartAndDueDates(project) {
    if (!project) return { startDate: '', dueDate: '' };
    const raw = project.raw || project;
    let startDate = toInputDateString(project.startDate || raw?.startDate || raw?.start_date || '');
    let dueDate = toInputDateString(project.dueDate || raw?.dueDate || raw?.due_date || raw?.endDate || raw?.end_date || '');

    if ((!startDate || !dueDate) && project.dates && String(project.dates).includes(' - ')) {
        const parts = String(project.dates).split(' - ');
        if (!startDate && parts[0]) startDate = toInputDateString(parts[0]);
        if (!dueDate && parts[1]) dueDate = toInputDateString(parts[1]);
    }
    return { startDate, dueDate };
}

// Edit Project Modal Component (Owner / ADMIN / GOD only)
function EditProjectModal({
    isOpen,
    project,
    onClose,
    onProjectUpdated,
    users = [],
    loadingUsers = false,
    onEnsureUsersLoaded,
    onShowToast
}) {
    const [title, setTitle] = useState('');
    const [desc, setDesc] = useState('');
    const [status, setStatus] = useState('ACTIVE');
    const [owner, setOwner] = useState('');
    const [startDate, setStartDate] = useState('');
    const [dueDate, setDueDate] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const [isOwnerPickerOpen, setIsOwnerPickerOpen] = useState(false);

    useEffect(() => {
        if (isOpen && project) {
            const parsedDates = parseProjectStartAndDueDates(project);
            setTitle(project.title || project.name || '');
            setDesc(project.desc || project.description || '');
            setStatus((project.status || 'ACTIVE').toUpperCase());
            const ownerVal = typeof project.owner === 'object' && project.owner !== null
                ? (project.owner.username || project.owner.fullname || project.owner.name || '')
                : String(project.owner || '');
            setOwner(ownerVal.replace(/^@+/, ''));
            setStartDate(parsedDates.startDate);
            setDueDate(parsedDates.dueDate);
            setIsOwnerPickerOpen(false);
        }
    }, [isOpen, project]);

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && isOpen) {
                if (isOwnerPickerOpen) {
                    setIsOwnerPickerOpen(false);
                } else {
                    onClose();
                }
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen, onClose, isOwnerPickerOpen]);

    if (!isOpen || !project) return null;

    const handleOpenOwnerLookup = () => {
        setIsOwnerPickerOpen(true);
        if (onEnsureUsersLoaded) {
            onEnsureUsersLoaded();
        }
    };

    const handleSave = async (e) => {
        e.preventDefault();
        const trimmedTitle = title.trim();
        if (!trimmedTitle) {
            if (onShowToast) onShowToast('Project title cannot be empty!', 'error');
            return;
        }

        const origDates = parseProjectStartAndDueDates(project);
        const origTitle = String(project.title || project.name || '').trim();
        const origDesc = String(project.desc || project.description || '').trim();
        const origStatus = String(project.status || 'ACTIVE').toUpperCase();
        const origOwner = (typeof project.owner === 'object' && project.owner !== null
            ? (project.owner.username || project.owner.fullname || project.owner.name || '')
            : String(project.owner || '')
        ).replace(/^@+/, '').trim();

        const nextDesc = desc.trim();
        const nextStatus = String(status || 'ACTIVE').toUpperCase();
        const nextOwner = owner.trim().replace(/^@+/, '');
        const nextStartDate = toInputDateString(startDate);
        const nextDueDate = toInputDateString(dueDate);

        const payload = {
            name: trimmedTitle !== origTitle ? trimmedTitle : null,
            description: nextDesc !== origDesc ? nextDesc : null,
            status: nextStatus !== origStatus ? nextStatus : null,
            owner: nextOwner !== origOwner ? nextOwner : null,
            startDate: nextStartDate !== origDates.startDate ? (nextStartDate || null) : null,
            dueDate: nextDueDate !== origDates.dueDate ? (nextDueDate || null) : null
        };

        setIsSaving(true);
        try {
            let updatedRes = null;
            try {
                updatedRes = await request.put(`/api/projects/${project.id}`, payload);
            } catch (putErr) {
                try {
                    updatedRes = await request.patch(`/api/projects/${project.id}`, payload);
                } catch (patchErr) {
                    throw putErr || patchErr;
                }
            }

            const updatedDatesStr = nextStartDate && nextDueDate
                ? `${nextStartDate} - ${nextDueDate}`
                : (project.dates || '');

            const updatedProject = {
                ...project,
                title: trimmedTitle,
                desc: nextDesc,
                status: nextStatus,
                owner: nextOwner || project.owner,
                startDate: nextStartDate,
                dueDate: nextDueDate,
                dates: updatedDatesStr,
                raw: {
                    ...(project.raw || {}),
                    ...(updatedRes?.data || updatedRes || {}),
                    name: trimmedTitle,
                    title: trimmedTitle,
                    description: nextDesc,
                    status: nextStatus,
                    owner: nextOwner || project.owner,
                    startDate: nextStartDate || null,
                    dueDate: nextDueDate || null
                }
            };

            if (onProjectUpdated) {
                onProjectUpdated(updatedProject);
            }
            if (onShowToast) {
                onShowToast('Project updated successfully!', 'success');
            }
            onClose();
        } catch (err) {
            console.error(`Failed to update project ${project.id}:`, err);
            const errMsg = err?.response?.data?.message || err?.message || 'Failed to update project. Please try again.';
            if (onShowToast) {
                onShowToast(errMsg, 'error');
            }
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <React.Fragment>
            <div
                className="members-modal-overlay"
                id="editProjectModalOverlay"
                onClick={(e) => {
                    if (e.target.id === 'editProjectModalOverlay') {
                        onClose();
                    }
                }}
            >
                <div className="task-detail-modal-card" onClick={(e) => e.stopPropagation()}>
                    <div className="task-modal-header">
                        <h2 className="task-modal-title">Edit project</h2>
                        <button
                            type="button"
                            className="task-modal-close-btn"
                            aria-label="Close"
                            onClick={onClose}
                        >
                            <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinecap="round" strokeLinejoin="round">
                                <line x1="18" y1="6" x2="6" y2="18" />
                                <line x1="6" y1="6" x2="18" y2="18" />
                            </svg>
                        </button>
                    </div>

                    <hr className="task-modal-divider" />

                    <form onSubmit={handleSave}>
                        <div className="task-modal-edit-body" style={{ paddingTop: 0 }}>
                            {/* Title */}
                            <div className="task-modal-form-group">
                                <label htmlFor="editProjectTitleInput" className="task-modal-form-label">Title:</label>
                                <input
                                    type="text"
                                    id="editProjectTitleInput"
                                    className="task-modal-input"
                                    value={title}
                                    onChange={(e) => setTitle(e.target.value)}
                                    placeholder="Project title..."
                                    required
                                    autoFocus
                                />
                            </div>

                            {/* Description */}
                            <div className="task-modal-form-group">
                                <label htmlFor="editProjectDescInput" className="task-modal-form-label">Description:</label>
                                <textarea
                                    id="editProjectDescInput"
                                    className="task-modal-textarea"
                                    rows={4}
                                    value={desc}
                                    onChange={(e) => setDesc(e.target.value)}
                                    placeholder="Project description..."
                                />
                            </div>

                            {/* Status & Owner Row */}
                            <div className="task-modal-form-row">
                                <div className="task-modal-form-col">
                                    <label htmlFor="editProjectStatusSelect" className="task-modal-form-label">Status:</label>
                                    <select
                                        id="editProjectStatusSelect"
                                        className="task-modal-select"
                                        value={status}
                                        onChange={(e) => setStatus(e.target.value)}
                                    >
                                        <option value="PLANNING">PLANNING</option>
                                        <option value="ACTIVE">ACTIVE</option>
                                        <option value="ON_HOLD">ON_HOLD</option>
                                        <option value="COMPLETED">COMPLETED</option>
                                        <option value="ARCHIVED">ARCHIVED</option>
                                    </select>
                                </div>

                                <div className="task-modal-form-col">
                                    <label htmlFor="editProjectOwnerInput" className="task-modal-form-label">Owner:</label>
                                    <div className="task-modal-input-with-button">
                                        <input
                                            type="text"
                                            id="editProjectOwnerInput"
                                            className="task-modal-input"
                                            placeholder="Owner username (e.g. KDT)..."
                                            value={owner}
                                            onChange={(e) => setOwner(e.target.value)}
                                        />
                                        <button
                                            type="button"
                                            className="task-modal-search-btn"
                                            onClick={handleOpenOwnerLookup}
                                            title="Search and select owner"
                                            aria-label="Search and select owner"
                                        >
                                            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                                                <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
                                            </svg>
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {/* Start Date & Due Date Row */}
                            <div className="task-modal-form-row">
                                <div className="task-modal-form-col">
                                    <label htmlFor="editProjectStartDateInput" className="task-modal-form-label">Start Date:</label>
                                    <input
                                        type="date"
                                        id="editProjectStartDateInput"
                                        className="task-modal-input"
                                        value={startDate}
                                        onChange={(e) => setStartDate(e.target.value)}
                                    />
                                </div>

                                <div className="task-modal-form-col">
                                    <label htmlFor="editProjectDueDateInput" className="task-modal-form-label">Due Date:</label>
                                    <input
                                        type="date"
                                        id="editProjectDueDateInput"
                                        className="task-modal-input"
                                        value={dueDate}
                                        onChange={(e) => setDueDate(e.target.value)}
                                    />
                                </div>
                            </div>
                        </div>

                        <div className="sort-modal-footer">
                            <button
                                type="button"
                                className="btn-sort-cancel"
                                onClick={onClose}
                                disabled={isSaving}
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="btn-sort-apply"
                                disabled={isSaving}
                            >
                                {isSaving ? 'Saving...' : 'Save Changes'}
                            </button>
                        </div>
                    </form>
                </div>
            </div>

            {isOwnerPickerOpen && (
                <AssigneeSelectModal
                    isOpen={isOwnerPickerOpen}
                    onClose={() => setIsOwnerPickerOpen(false)}
                    users={users}
                    loading={loadingUsers}
                    title="Select Owner"
                    onSelectUser={(u) => {
                        setOwner(u.username || u.fullname || '');
                        setIsOwnerPickerOpen(false);
                    }}
                />
            )}
        </React.Fragment>
    );
}

// New Task Footer Action
function NewTaskFooter({ onOpenEditProject, onOpenMembers, currentProjectId, canManageProject }) {
    const restrictedTitle = 'Only the project owner, ADMIN, or GOD can perform this action';

    return (
        <div className="new-task-footer-row">
            <span className="new-task-label">Assign new task?</span>
            <div className="new-task-buttons-group">
                <button
                    type="button"
                    className="btn-add-members"
                    onClick={onOpenEditProject}
                    disabled={!canManageProject}
                    title={canManageProject ? 'Edit current project' : restrictedTitle}
                >
                    Edit project
                </button>
                <button
                    type="button"
                    className="btn-add-members"
                    onClick={onOpenMembers}
                    disabled={!canManageProject}
                    title={canManageProject ? 'Edit project members' : restrictedTitle}
                >
                    Edit members
                </button>
                <Link
                    to={currentProjectId ? `/create-tasks?projectId=${encodeURIComponent(currentProjectId)}` : "/create-tasks"}
                    className="btn-assign-task"
                >
                    Assign new task
                </Link>
            </div>
        </div>
    );
}

// Normalize raw task object from REST or SSE into Kanban task shape
function formatTaskItem(t, fallbackUsername = 'KDT') {
    const datesFormatted = t.dates || (t.start_date && t.end_date
        ? `${t.start_date} - ${t.end_date}`
        : (t.startDate && t.endDate
            ? `${t.startDate} - ${t.endDate}`
            : (t.dates || '')));

    const rawDue = t.dueDate || t.due_date || t.deadline || t.endDate || t.end_date || '';

    return {
        id: String(t.id ?? t._id ?? Math.random()),
        title: t.title || t.name || 'Task',
        priority: (t.priority || 'MEDIUM').toUpperCase(),
        assigner: t.assigner || t.assignee || t.createdBy || t.assignedTo || fallbackUsername || 'KDT',
        desc: t.desc || t.description || '',
        status: (t.status || 'TODO').toUpperCase(),
        dates: datesFormatted,
        assignedTo: t.assignedTo || t.assignee || t.assigner || fallbackUsername || 'Unassigned',
        dueDate: rawDue || datesFormatted || '',
        raw: t
    };
}

// Fetch a single project's metadata, full tasks, and involved users
async function fetchSingleProjectData(projId, uname, { throwOnAllFailed = false } = {}) {
    if (!projId) return null;

    let projFetchFailed = false;
    let tasksFetchFailed = false;

    const [projResResult, taskResResult, pUsersResResult] = await Promise.allSettled([
        request.get(`/api/projects/${projId}`),
        request.get(`/api/projects/${projId}/tasks`),
        request.get(`/api/users?projectId=${projId}`)
    ]);

    let projData = null;
    if (projResResult.status === 'fulfilled') {
        const projRes = projResResult.value;
        projData = projRes?.data || projRes;
    } else {
        projFetchFailed = true;
        console.error(`Failed to fetch project info for ${projId}:`, projResResult.reason);
    }

    let taskList = [];
    if (taskResResult.status === 'fulfilled') {
        const taskRes = taskResResult.value;
        taskList = Array.isArray(taskRes) ? taskRes : (taskRes && Array.isArray(taskRes.data) ? taskRes.data : []);
    } else {
        tasksFetchFailed = true;
        console.error(`Failed to fetch tasks for project ${projId}:`, taskResResult.reason);
    }

    if (throwOnAllFailed && projFetchFailed && tasksFetchFailed) {
        throw new Error(`Failed to fetch project ${projId} and its tasks`);
    }

    const formattedTasks = taskList.map(t => formatTaskItem(t, uname));

    // Initially sort tasks by priority: URGENT -> HIGH -> MEDIUM -> LOW
    formattedTasks.sort((a, b) => getPriorityRank(a.priority) - getPriorityRank(b.priority));

    const pDatesFormatted = projData?.dates || (projData?.start_date && projData?.end_date
        ? `${projData.start_date} - ${projData.end_date}`
        : (projData?.startDate && projData?.endDate
            ? `${projData.startDate} - ${projData.endDate}`
            : ''));

    let pUsers = [];
    if (pUsersResResult.status === 'fulfilled') {
        const pUsersRes = pUsersResResult.value;
        const uList = Array.isArray(pUsersRes) ? pUsersRes : (pUsersRes && Array.isArray(pUsersRes.data) ? pUsersRes.data : []);
        if (uList && uList.length > 0) {
            pUsers = uList.map(u => ({
                id: String(u.id || u._id || Math.random()),
                fullname: u.full_name || u.fullName || u.fullname || u.name || u.username || 'User',
                username: u.username || '',
                image: resolveUserAvatar(u)
            }));
        }
    } else {
        console.error(`Failed to fetch project users for project ${projId} (/api/users?projectId=${projId}):`, pUsersResResult.reason);
    }

    if (pUsers.length === 0) {
        if (projData?.users && Array.isArray(projData.users) && projData.users.length > 0) {
            pUsers = projData.users.map(u => (typeof u === 'object' && u !== null ? { ...u, image: resolveUserAvatar(u) } : u));
        } else {
            pUsers = [
                { id: '0', fullname: 'No one', username: 'No one', image: DEFAULT_AVATAR_URL }
            ];
        }
    }

    return {
        id: String(projData?.id || projId),
        title: projData?.title || projData?.name || `Project ${projId}`,
        desc: projData?.description || projData?.desc || '',
        status: (projData?.status || 'ACTIVE').toUpperCase(),
        dates: pDatesFormatted,
        startDate: toInputDateString(projData?.startDate || projData?.start_date || ''),
        dueDate: toInputDateString(projData?.dueDate || projData?.due_date || projData?.endDate || projData?.end_date || ''),
        owner: projData?.owner || projData?.createdBy || 'KDT',
        users: pUsers,
        tasks: formattedTasks,
        raw: projData || null
    };
}

// Initial data fetch for TanStack Query: loads only the user's project IDs + the first selected project
async function fetchTasksPageData(currentUser) {
    const userId = currentUser?.id;
    const uname = currentUser?.username;
    const loadEpoch = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    if (!userId || userId === "?") {
        return {
            currentUser: currentUser || { id: "?", fullname: "?", username: "?", image: DEFAULT_AVATAR_URL },
            projectIds: [],
            initialProjectId: null,
            initialIndex: 0,
            projects: [],
            loadEpoch
        };
    }

    // 1. Fetch user's project IDs via GET /api/users/{ID}
    let userData = null;
    try {
        const userRes = await request.get(`/api/users/${userId}`);
        userData = userRes?.data || userRes;
    } catch (uErr) {
        console.error(`Failed to fetch user /api/users/${userId}:`, uErr);
    }

    const rawUserProjects = (userData && Array.isArray(userData.projects))
        ? userData.projects
        : (Array.isArray(currentUser.projects) ? currentUser.projects : []);

    const seenProjectIds = new Set();
    const userProjectIds = [];
    const rawProjectEntries = [];
    rawUserProjects.forEach(item => {
        const pId = String(typeof item === 'object' && item !== null ? (item.id || item.projectId) : item).trim();
        if (pId && !seenProjectIds.has(pId)) {
            seenProjectIds.add(pId);
            userProjectIds.push(pId);
            rawProjectEntries.push({
                id: pId,
                title: typeof item === 'object' && item !== null ? (item.title || item.name || '') : ''
            });
        }
    });

    // Check if the user is attempting to access a specific project directly by link
    const urlParams = new URLSearchParams(window.location.search);
    const targetProjectId = urlParams.get('projectId') || urlParams.get('project');

    if (targetProjectId) {
        const cleanTarget = String(targetProjectId).toLowerCase().trim();
        const isAffiliated = userProjectIds.some(pId => pId.toLowerCase().trim() === cleanTarget);
        if (!isAffiliated) {
            return {
                currentUser,
                projectIds: [],
                initialProjectId: null,
                initialIndex: 0,
                projects: [],
                unauthorized: true,
                requestedProjectId: targetProjectId,
                loadEpoch
            };
        }
    }

    if (userProjectIds.length === 0) {
        return {
            currentUser,
            projectIds: [],
            initialProjectId: null,
            initialIndex: 0,
            projects: [],
            unauthorized: false,
            requestedProjectId: targetProjectId,
            loadEpoch
        };
    }

    // 2. Determine which single project will be selected first
    let initialIndex = 0;
    if (targetProjectId) {
        const cleanTarget = String(targetProjectId).toLowerCase().trim();
        const matchedIdx = userProjectIds.findIndex(pId => pId.toLowerCase().trim() === cleanTarget);
        if (matchedIdx !== -1) {
            initialIndex = matchedIdx;
        }
    } else {
        const searchParam = urlParams.get('search');
        if (searchParam) {
            const cleanSearch = String(searchParam).toLowerCase().trim();
            const matchedIdx = rawProjectEntries.findIndex(entry =>
                entry.id.toLowerCase().trim() === cleanSearch ||
                (entry.title && entry.title.toLowerCase().includes(cleanSearch))
            );
            if (matchedIdx !== -1) {
                initialIndex = matchedIdx;
            }
        }
    }

    const initialProjectId = userProjectIds[initialIndex];

    // 3. Load ONLY the first selected project (full tasks, info, and users)
    const initialProject = await fetchSingleProjectData(initialProjectId, uname, { throwOnAllFailed: true });

    return {
        currentUser,
        projectIds: userProjectIds,
        initialProjectId,
        initialIndex,
        projects: initialProject ? [initialProject] : [],
        unauthorized: false,
        requestedProjectId: targetProjectId,
        loadEpoch
    };
}

// Inner Task Content with TanStack Query
function TaskContent() {
    const { isDark } = useTheme();
    const { currentUser, refetch: refetchCurrentUser } = useCurrentUser();
    const [searchParams, setSearchParams] = useSearchParams();
    const client = useQueryClient();

    const taskQueryKey = useMemo(() => ['taskPageData', currentUser.id], [currentUser.id]);

    // Notification Toast State
    const [toast, setToast] = useState(null);

    // Selected Task State for Detail Prompt Modal
    const [selectedTask, setSelectedTask] = useState(null);

    // Modal State for Global or Project users prompt
    const [modalConfig, setModalConfig] = useState({
        isOpen: false,
        title: 'Edit Members',
        users: [],
        loading: false,
        isEditMode: false
    });
    const [actionLoadingId, setActionLoadingId] = useState(null);
    const [globalUsers, setGlobalUsers] = useState([]);
    const [loadingGlobalUsers, setLoadingGlobalUsers] = useState(false);

    // Sort / Filter Modal State
    const [isSortModalOpen, setIsSortModalOpen] = useState(false);
    const [activeSortFilter, setActiveSortFilter] = useState(null);
    const [sortModalResetKey, setSortModalResetKey] = useState(0);

    // Edit Project Modal State
    const [isEditProjectModalOpen, setIsEditProjectModalOpen] = useState(false);

    // Active Project Index & ID tracking
    const [currentProjectIndex, setCurrentProjectIndex] = useState(0);
    const [selectedProjectId, setSelectedProjectId] = useState(null);
    const initialSyncDoneRef = useRef(false);
    const lastUrlProjectIdRef = useRef(null);

    // Progressive / adjacent project loading state
    const inFlightProjectKeysRef = useRef(new Set());
    const [failedProjectIds, setFailedProjectIds] = useState({});
    const currentLoadEpochRef = useRef(null);

    // Live Search Query State
    const [searchQuery, setSearchQuery] = useState(searchParams.get('search') || '');

    // TanStack Query for User and Tasks
    const {
        data,
        isPending: loading,
        isFetching,
        isError: loadError,
        refetch: fetchUserAndTasks
    } = useQuery({
        queryKey: taskQueryKey,
        queryFn: () => fetchTasksPageData(currentUser),
        enabled: Boolean(currentUser && currentUser.id !== '?'),
    });

    const handleTasksReload = useCallback(async () => {
        if (!currentUser || currentUser.id === '?') {
            await refetchCurrentUser();
            return;
        }
        return fetchUserAndTasks({ cancelRefetch: true });
    }, [currentUser, refetchCurrentUser, fetchUserAndTasks]);

    const {
        showReload: showTasksReload,
        isReloading: isTasksReloading,
        handleReload: onTasksReloadClick
    } = useReloadTimeout({
        loading: loading || isFetching,
        error: loadError,
        hasData: Boolean(data),
        onReload: handleTasksReload
    });

    const projectIds = useMemo(() => data?.projectIds || [], [data?.projectIds]);
    const projects = useMemo(() => data?.projects || [], [data?.projects]);
    const loadEpoch = data?.loadEpoch || 'init';
    currentLoadEpochRef.current = loadEpoch;

    const targetUrlProjectId = searchParams.get('projectId') || searchParams.get('project');
    const isUnauthorized = Boolean(
        data?.unauthorized ||
        (!loading && targetUrlProjectId && (
            projectIds.length === 0 || !projectIds.some(id => String(id).toLowerCase().trim() === String(targetUrlProjectId).toLowerCase().trim())
        ))
    );

    const activeProjectId = useMemo(() => {
        if (projectIds.length === 0) return null;
        if (selectedProjectId && projectIds.some(id => String(id) === String(selectedProjectId))) {
            return String(selectedProjectId);
        }
        if (data?.initialProjectId && projectIds.some(id => String(id) === String(data.initialProjectId))) {
            return String(data.initialProjectId);
        }
        return String(projectIds[0]);
    }, [projectIds, selectedProjectId, data?.initialProjectId]);

    const activeProjectIndex = useMemo(() => {
        if (projectIds.length === 0) return 0;
        if (activeProjectId) {
            const idx = projectIds.findIndex(id => String(id) === String(activeProjectId));
            if (idx !== -1) return idx;
        }
        return Math.max(0, Math.min(currentProjectIndex, projectIds.length - 1));
    }, [projectIds, activeProjectId, currentProjectIndex]);

    // Active project determined strictly by activeProjectId (null while still fetching)
    const currentProject = useMemo(() => {
        if (!projects || projects.length === 0 || !activeProjectId) return null;
        return projects.find(p => String(p.id) === String(activeProjectId)) || null;
    }, [projects, activeProjectId]);

    // Load a single project by ID and merge into query cache without blocking other UI
    const loadSingleProject = useCallback(async (projId, epoch) => {
        if (!projId || !currentUser || currentUser.id === '?') return;
        const cleanId = String(projId);
        const flightKey = `${epoch}:${cleanId}`;

        if (inFlightProjectKeysRef.current.has(flightKey)) return;

        const existingData = client.getQueryData(taskQueryKey);
        if (!existingData || existingData.loadEpoch !== epoch) return;
        if (existingData.projects?.some(p => String(p.id) === cleanId)) return;

        inFlightProjectKeysRef.current.add(flightKey);
        setFailedProjectIds(prev => {
            if (!prev[flightKey]) return prev;
            const next = { ...prev };
            delete next[flightKey];
            return next;
        });

        try {
            const loadedProject = await fetchSingleProjectData(cleanId, currentUser.username, { throwOnAllFailed: true });
            if (!loadedProject) {
                if (currentLoadEpochRef.current === epoch) {
                    setFailedProjectIds(prev => ({ ...prev, [flightKey]: true }));
                }
                return;
            }

            client.setQueryData(taskQueryKey, (old) => {
                if (!old || old.loadEpoch !== epoch) return old;
                const prevProjects = Array.isArray(old.projects) ? old.projects : [];
                if (prevProjects.some(p => String(p.id) === String(loadedProject.id))) {
                    return old;
                }
                return {
                    ...old,
                    projects: [...prevProjects, loadedProject]
                };
            });
        } catch (err) {
            console.error(`Failed to load project ${cleanId}:`, err);
            if (currentLoadEpochRef.current === epoch) {
                setFailedProjectIds(prev => ({ ...prev, [flightKey]: true }));
            }
        } finally {
            inFlightProjectKeysRef.current.delete(flightKey);
        }
    }, [client, taskQueryKey, currentUser]);

    // After the active project is loaded & displayed, load 3 adjacent projects: 2 right (+1, +2) and 1 left (-1).
    // When navigating via btn-nav-project, ensure the target project (if unloaded) loads first, then load its missing adjacent projects.
    useEffect(() => {
        if (loading || isUnauthorized || !data || projectIds.length === 0) return;

        const epoch = data.loadEpoch;
        const total = projectIds.length;
        const safeIdx = Math.max(0, Math.min(activeProjectIndex, total - 1));
        const activeId = projectIds[safeIdx];
        if (!activeId) return;

        const loadedIdSet = new Set(projects.map(p => String(p.id)));

        // If active project isn't loaded yet, load ONLY it first so it displays ASAP
        if (!loadedIdSet.has(String(activeId))) {
            const flightKey = `${epoch}:${String(activeId)}`;
            if (!failedProjectIds[flightKey]) {
                loadSingleProject(activeId, epoch);
            }
            return;
        }

        if (total <= 1) return;

        // 2 for right (+1, +2) and 1 for left (-1)
        const adjacentIndices = [
            (safeIdx + 1) % total,
            (safeIdx + 2) % total,
            (safeIdx - 1 + total) % total
        ];

        const uniqueAdjacentIds = [];
        const seenIds = new Set([String(activeId)]);
        adjacentIndices.forEach((idx) => {
            const adjId = projectIds[idx];
            if (adjId != null) {
                const strId = String(adjId);
                if (!seenIds.has(strId)) {
                    seenIds.add(strId);
                    uniqueAdjacentIds.push(strId);
                }
            }
        });

        uniqueAdjacentIds.forEach((adjId) => {
            const flightKey = `${epoch}:${adjId}`;
            if (!loadedIdSet.has(adjId) && !failedProjectIds[flightKey]) {
                loadSingleProject(adjId, epoch);
            }
        });
    }, [loading, isUnauthorized, data, projectIds, projects, activeProjectIndex, failedProjectIds, loadSingleProject]);

    // Real-time SSE connection for active project task updates:
    // GET /api/projects/{projectId}/tasks/stream?token=...
    useEffect(() => {
        if (
            !activeProjectId ||
            loading ||
            isUnauthorized ||
            !currentUser ||
            currentUser.id === '?' ||
            typeof window === 'undefined' ||
            typeof window.EventSource === 'undefined'
        ) {
            return;
        }

        const jwtToken = localStorage.getItem('token') || '';
        const apiBase = (request?.defaults?.baseURL || 'https://kdttaskflow.onrender.com').replace(/\/+$/, '');
        const streamUrl = `${apiBase}/api/projects/${encodeURIComponent(activeProjectId)}/tasks/stream${jwtToken ? `?token=${encodeURIComponent(jwtToken)}` : ''}`;

        let eventSource;
        try {
            eventSource = new EventSource(streamUrl, { withCredentials: true });
        } catch (err) {
            try {
                eventSource = new EventSource(streamUrl);
            } catch (fallbackErr) {
                console.error('Failed to initialize task SSE EventSource:', fallbackErr);
                return;
            }
        }

        const resolveEventProjectId = (rawItem) => {
            const rawProj = rawItem?.projectId ?? rawItem?.project_id ?? (typeof rawItem?.project === 'object' && rawItem?.project !== null ? rawItem.project?.id : rawItem?.project) ?? activeProjectId;
            return String(rawProj);
        };

        const upsertTaskInCache = (rawTask, isCreate) => {
            if (!rawTask || (rawTask.id === undefined && rawTask._id === undefined)) return;

            const formatted = formatTaskItem(rawTask, currentUser?.username);
            const targetProjId = resolveEventProjectId(rawTask);

            client.setQueryData(taskQueryKey, (old) => {
                if (!old || !Array.isArray(old.projects)) return old;

                let didChange = false;
                const updatedProjects = old.projects.map((proj) => {
                    if (String(proj.id) !== String(targetProjId)) return proj;

                    const existingTasks = Array.isArray(proj.tasks) ? proj.tasks : [];
                    const existingIdx = existingTasks.findIndex(t => String(t.id) === String(formatted.id));
                    didChange = true;

                    if (existingIdx !== -1) {
                        const nextTasks = existingTasks.map((t, idx) =>
                            idx === existingIdx ? { ...t, ...formatted } : t
                        );
                        return { ...proj, tasks: nextTasks };
                    }

                    const nextTasks = [...existingTasks, formatted];
                    if (isCreate) {
                        nextTasks.sort((a, b) => getPriorityRank(a.priority) - getPriorityRank(b.priority));
                    }
                    return { ...proj, tasks: nextTasks };
                });

                return didChange ? { ...old, projects: updatedProjects } : old;
            });

            setSelectedTask(prev => (prev && String(prev.id) === String(formatted.id) ? { ...prev, ...formatted } : prev));
        };

        const removeTaskFromCache = (rawPayload) => {
            const rawId = rawPayload?.taskId ?? rawPayload?.task_id ?? rawPayload?.id ?? rawPayload?._id ?? (typeof rawPayload === 'string' || typeof rawPayload === 'number' ? rawPayload : '');
            const deletedId = rawId !== undefined && rawId !== null ? String(rawId) : '';
            if (!deletedId) return;

            const rawProj = rawPayload?.projectId ?? rawPayload?.project_id ?? null;
            const targetProjId = rawProj !== undefined && rawProj !== null ? String(rawProj) : null;

            client.setQueryData(taskQueryKey, (old) => {
                if (!old || !Array.isArray(old.projects)) return old;

                let didChange = false;
                const updatedProjects = old.projects.map((proj) => {
                    if (targetProjId && String(proj.id) !== targetProjId) return proj;
                    const existingTasks = Array.isArray(proj.tasks) ? proj.tasks : [];
                    if (!existingTasks.some(t => String(t.id) === deletedId)) return proj;

                    didChange = true;
                    return {
                        ...proj,
                        tasks: existingTasks.filter(t => String(t.id) !== deletedId)
                    };
                });

                return didChange ? { ...old, projects: updatedProjects } : old;
            });

            setSelectedTask(prev => (prev && String(prev.id) === deletedId ? null : prev));
        };

        eventSource.addEventListener('CONNECTED', (e) => {
            try {
                const payload = e.data ? JSON.parse(e.data) : {};
                console.debug('Tasks SSE connected:', payload);
            } catch {
                // ignore malformed handshake payload
            }
        });

        eventSource.addEventListener('TASK_CREATED', (e) => {
            try {
                const event = JSON.parse(e.data);
                upsertTaskInCache(event?.task || event?.data || event, true);
            } catch (err) {
                console.error('Failed to handle TASK_CREATED SSE event:', err);
            }
        });

        eventSource.addEventListener('TASK_UPDATED', (e) => {
            try {
                const event = JSON.parse(e.data);
                upsertTaskInCache(event?.task || event?.data || event, false);
            } catch (err) {
                console.error('Failed to handle TASK_UPDATED SSE event:', err);
            }
        });

        eventSource.addEventListener('TASK_DELETED', (e) => {
            try {
                const event = JSON.parse(e.data);
                removeTaskFromCache(event?.task || event?.data || event);
            } catch (err) {
                console.error('Failed to handle TASK_DELETED SSE event:', err);
            }
        });

        eventSource.addEventListener('message', (e) => {
            try {
                if (!e.data) return;
                const event = JSON.parse(e.data);
                const eventType = String(event?.type || event?.event || event?.action || '').toUpperCase();
                if (eventType === 'TASK_CREATED') {
                    upsertTaskInCache(event?.task || event?.data || event, true);
                } else if (eventType === 'TASK_UPDATED') {
                    upsertTaskInCache(event?.task || event?.data || event, false);
                } else if (eventType === 'TASK_DELETED') {
                    removeTaskFromCache(event?.task || event?.data || event);
                }
            } catch {
                // ignore non-JSON keep-alive messages
            }
        });

        eventSource.addEventListener('HEARTBEAT', () => {
            // keep-alive
        });

        eventSource.onerror = (err) => {
            console.debug('Task SSE connection notice:', err);
        };

        return () => {
            eventSource.close();
        };
    }, [activeProjectId, loading, isUnauthorized, currentUser, client, taskQueryKey]);

    // Switch to Previous Project
    const handlePrevProject = () => {
        if (!projectIds || projectIds.length === 0) return;
        const currentIdx = projectIds.findIndex(id => String(id) === String(activeProjectId));
        const safeIdx = currentIdx !== -1 ? currentIdx : 0;
        const prevIdx = safeIdx > 0 ? safeIdx - 1 : projectIds.length - 1;
        const targetProjId = projectIds[prevIdx];
        if (targetProjId) {
            lastUrlProjectIdRef.current = String(targetProjId);
            setSelectedProjectId(String(targetProjId));
            setCurrentProjectIndex(prevIdx);
            setSearchParams(prev => {
                const next = new URLSearchParams(prev);
                next.set('projectId', String(targetProjId));
                return next;
            }, { replace: true });
        }
    };

    // Switch to Next Project
    const handleNextProject = () => {
        if (!projectIds || projectIds.length === 0) return;
        const currentIdx = projectIds.findIndex(id => String(id) === String(activeProjectId));
        const safeIdx = currentIdx !== -1 ? currentIdx : 0;
        const nextIdx = safeIdx < projectIds.length - 1 ? safeIdx + 1 : 0;
        const targetProjId = projectIds[nextIdx];
        if (targetProjId) {
            lastUrlProjectIdRef.current = String(targetProjId);
            setSelectedProjectId(String(targetProjId));
            setCurrentProjectIndex(nextIdx);
            setSearchParams(prev => {
                const next = new URLSearchParams(prev);
                next.set('projectId', String(targetProjId));
                return next;
            }, { replace: true });
        }
    };

    // Mutation for updating task status with TanStack Query
    const updateTaskStatusMutation = useMutation({
        mutationFn: async ({ taskId, nextStatus }) => {
            return request.put(`/api/tasks/${taskId}`, {
                status: nextStatus
            });
        },
        onMutate: async ({ taskId, nextStatus }) => {
            // Optimistic update
            await client.cancelQueries({ queryKey: taskQueryKey });
            const previousData = client.getQueryData(taskQueryKey);

            client.setQueryData(taskQueryKey, (old) => {
                if (!old || !old.projects) return old;
                const updatedProjects = old.projects.map((proj) => {
                    if (String(proj.id) !== String(currentProject?.id)) return proj;
                    const updatedTasks = proj.tasks.map(t => {
                        if (String(t.id) !== String(taskId)) return t;
                        return { ...t, status: nextStatus };
                    });
                    return { ...proj, tasks: updatedTasks };
                });
                return { ...old, projects: updatedProjects };
            });

            return { previousData };
        },
        onError: (err, variables, context) => {
            if (context?.previousData) {
                client.setQueryData(taskQueryKey, context.previousData);
            }
            console.error(`Failed to update status for task ${variables.taskId}:`, err);
            const errMsg = err?.response?.data?.message || err?.message || 'Failed to update task status!';
            setToast({
                message: errMsg,
                type: 'error'
            });
            client.invalidateQueries({ queryKey: taskQueryKey });
        },
        onSuccess: (res, variables) => {
            setToast({
                message: `Task moved to ${variables.nextStatus}!`,
                type: 'success'
            });
        }
    });

    // Drag-and-drop task reorder and status mutation handler
    const handleTaskDrop = ({ taskId, targetColumnKey, targetIndex }) => {
        if (!currentProject) return;

        const allTasks = currentProject.tasks || [];
        const taskToMove = allTasks.find(t => String(t.id) === String(taskId));
        if (!taskToMove) return;

        const targetColDef = COLUMNS_DEF.find(c => c.key === targetColumnKey);
        if (!targetColDef) return;

        const isSameColumn = targetColDef.matcher(taskToMove.status);
        const newStatus = isSameColumn ? taskToMove.status : targetColDef.statusValue;

        const updatedTasks = reorderTasks({
            allTasks,
            draggedTaskId: taskId,
            targetColumnKey,
            targetIndex,
            newStatus,
            columnsDef: COLUMNS_DEF
        });

        // Optimistically update query cache
        client.setQueryData(taskQueryKey, (old) => {
            if (!old || !old.projects) return old;
            const updatedProjects = old.projects.map((proj) => {
                if (String(proj.id) !== String(currentProject.id)) return proj;
                return { ...proj, tasks: updatedTasks };
            });
            return { ...old, projects: updatedProjects };
        });

        // If status changed, call backend mutation to update status
        if (newStatus !== taskToMove.status) {
            updateTaskStatusMutation.mutate({ taskId, nextStatus: newStatus });
        }

        // Send task alteration notification for involved project members
        sendTaskChangeNotification({
            currentProject,
            currentUser,
            actionType: 'rearranged'
        });
    };

    // Interactive Task Action Button
    const handleTaskAction = (taskToMove) => {
        let currentStatus = (taskToMove.status || '').toUpperCase();
        let nextStatus = 'IN_PROGRESS';

        if (currentStatus === 'TODO' || currentStatus === 'TO_DO' || currentStatus === 'PLANNING' || currentStatus === 'BACKLOG') {
            nextStatus = 'IN_PROGRESS';
        } else if (currentStatus === 'IN_PROGRESS' || currentStatus === 'DOING' || currentStatus === 'IN_REVIEW' || currentStatus === 'ON_HOLD') {
            nextStatus = 'DONE';
        } else if (currentStatus === 'DONE' || currentStatus === 'FINISHED') {
            nextStatus = 'CANCELLED';
        } else if (currentStatus === 'CANCELLED' || currentStatus === 'CANCELED' || currentStatus === 'ARCHIVED') {
            nextStatus = 'TODO';
        } else {
            nextStatus = 'IN_PROGRESS';
        }

        updateTaskStatusMutation.mutate({ taskId: taskToMove.id, nextStatus });

        // Send task alteration notification for involved project members
        sendTaskChangeNotification({
            currentProject,
            currentUser,
            actionType: 'rearranged'
        });
    };

    // Update task details handler (called from TaskDetailModal)
    const handleTaskUpdated = (updatedTask) => {
        setSelectedTask(updatedTask);

        // Update task in TanStack Query cache
        client.setQueryData(taskQueryKey, (old) => {
            if (!old || !old.projects) return old;
            const updatedProjects = old.projects.map((proj) => {
                if (String(proj.id) !== String(currentProject?.id)) return proj;
                const updatedTasks = proj.tasks.map((t) => {
                    if (String(t.id) !== String(updatedTask.id)) return t;
                    return { ...t, ...updatedTask };
                });
                return { ...proj, tasks: updatedTasks };
            });
            return { ...old, projects: updatedProjects };
        });

        // Send task alteration notification for involved project members
        sendTaskChangeNotification({
            currentProject,
            currentUser,
            actionType: 'updated',
            taskTitle: updatedTask?.title
        });
    };

    // Handle initial search and projectId query parameters without resetting on data mutations
    useEffect(() => {
        if (!projectIds || projectIds.length === 0) return;

        const projectIdParam = searchParams.get('projectId') || searchParams.get('project');

        if (!initialSyncDoneRef.current) {
            initialSyncDoneRef.current = true;
            lastUrlProjectIdRef.current = projectIdParam ? String(projectIdParam) : null;

            const searchParam = searchParams.get('search');
            if (searchParam) {
                setSearchQuery(searchParam);
            }

            if (projectIdParam) {
                const target = String(projectIdParam).toLowerCase().trim();
                const matchedIdx = projectIds.findIndex(id =>
                    String(id).toLowerCase().trim() === target
                );
                if (matchedIdx !== -1) {
                    setCurrentProjectIndex(matchedIdx);
                    setSelectedProjectId(String(projectIds[matchedIdx]));
                    return;
                }
            }

            const initialIdx = typeof data?.initialIndex === 'number'
                ? Math.max(0, Math.min(data.initialIndex, projectIds.length - 1))
                : 0;
            setSelectedProjectId(String(data?.initialProjectId || projectIds[initialIdx]));
            setCurrentProjectIndex(initialIdx);
            return;
        }

        // Handle external URL query changes (e.g. clicking a link or browser back/forward)
        const normalizedUrlProj = projectIdParam ? String(projectIdParam) : null;
        if (normalizedUrlProj !== lastUrlProjectIdRef.current) {
            lastUrlProjectIdRef.current = normalizedUrlProj;
            if (normalizedUrlProj) {
                const target = normalizedUrlProj.toLowerCase().trim();
                const matchedIdx = projectIds.findIndex(id =>
                    String(id).toLowerCase().trim() === target
                );
                if (matchedIdx !== -1) {
                    setCurrentProjectIndex(matchedIdx);
                    setSelectedProjectId(String(projectIds[matchedIdx]));
                }
            }
        }
    }, [searchParams, projectIds, data?.initialIndex, data?.initialProjectId]);

    // Fetch global users for Edit Members & Sort user lookup prompts
    const fetchGlobalUsers = useCallback(async () => {
        setLoadingGlobalUsers(true);
        setModalConfig(prev => prev.isEditMode ? { ...prev, loading: true } : prev);
        try {
            const data = await request.get('/api/users');
            const userList = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : null);
            if (userList && userList.length > 0) {
                const formatted = userList.map(u => ({
                    id: String(u.id || u._id || Math.random()),
                    fullname: u.full_name || u.fullName || u.fullname || u.name || u.username || 'User',
                    username: u.username || '',
                    image: resolveUserAvatar(u)
                }));
                setGlobalUsers(formatted);
                setModalConfig(prev => prev.isEditMode ? { ...prev, users: formatted, loading: false } : prev);
            } else {
                const defaultList = [
                    { id: '1', fullname: 'KDT', username: 'KDT', image: DEFAULT_AVATAR_URL },
                    { id: '2', fullname: 'Khang nig', username: 'Turtlely', image: DEFAULT_AVATAR_URL },
                    { id: '3', fullname: 'Ngo Do', username: 'NgoDo', image: DEFAULT_AVATAR_URL },
                    { id: '4', fullname: 'Eternal DESTROYER', username: 'CodeMaster', image: DEFAULT_AVATAR_URL },
                    { id: '5', fullname: 'USER', username: 'user', image: DEFAULT_AVATAR_URL },
                    { id: '6', fullname: 'dds', username: 'dds', image: DEFAULT_AVATAR_URL }
                ];
                setGlobalUsers(defaultList);
                setModalConfig(prev => prev.isEditMode ? { ...prev, users: defaultList, loading: false } : prev);
            }
        } catch (err) {
            console.error('Failed to fetch global users in Task.jsx:', err);
            const defaultList = [
                { id: '1', fullname: 'KDT', username: 'KDT', image: DEFAULT_AVATAR_URL },
                { id: '2', fullname: 'Khang nig', username: 'Turtlely', image: DEFAULT_AVATAR_URL },
                { id: '3', fullname: 'Ngo Do', username: 'NgoDo', image: DEFAULT_AVATAR_URL },
                { id: '4', fullname: 'Eternal DESTROYER', username: 'CodeMaster', image: DEFAULT_AVATAR_URL },
                { id: '5', fullname: 'USER', username: 'user', image: DEFAULT_AVATAR_URL },
                { id: '6', fullname: 'dds', username: 'dds', image: DEFAULT_AVATAR_URL }
            ];
            setGlobalUsers(defaultList);
            setModalConfig(prev => prev.isEditMode ? { ...prev, users: defaultList, loading: false } : prev);
        } finally {
            setLoadingGlobalUsers(false);
            setModalConfig(prev => ({ ...prev, loading: false }));
        }
    }, []);

    const handleEnsureUsersLoaded = useCallback(() => {
        if (globalUsers.length === 0 && !loadingGlobalUsers) {
            fetchGlobalUsers();
        }
    }, [globalUsers.length, loadingGlobalUsers, fetchGlobalUsers]);

    const isSortActive = Boolean(activeSortFilter);

    const handleSortButtonClick = () => {
        if (isSortActive) {
            setActiveSortFilter(null);
            setSortModalResetKey(prev => prev + 1);
            return;
        }
        setIsSortModalOpen(true);
    };

    const handleApplySort = (criteria) => {
        const hasFilter = Boolean(
            (criteria.assigner && criteria.assigner.trim()) ||
            (criteria.assignee && criteria.assignee.trim()) ||
            (criteria.priority && criteria.priority !== 'ALL') ||
            criteria.dueFrom ||
            criteria.dueTo
        );
        setActiveSortFilter(hasFilter ? criteria : null);
        setIsSortModalOpen(false);
    };

    const canManageProject = useMemo(() => {
        if (!currentProject || !currentUser || currentUser.id === '?') return false;
        const normalizedRole = String(currentUser.role || '').toUpperCase();
        if (normalizedRole.includes('ADMIN') || normalizedRole.includes('GOD')) {
            return true;
        }
        const ownerRaw = typeof currentProject.owner === 'object' && currentProject.owner !== null
            ? (currentProject.owner.username || currentProject.owner.id || currentProject.owner.name || currentProject.owner.fullname || '')
            : String(currentProject.owner || '');
        const cleanOwner = ownerRaw.replace(/^@+/, '').toLowerCase().trim();
        if (!cleanOwner) return false;
        return (
            (currentUser.username && String(currentUser.username).replace(/^@+/, '').toLowerCase().trim() === cleanOwner) ||
            (currentUser.fullname && String(currentUser.fullname).toLowerCase().trim() === cleanOwner) ||
            (currentUser.id && String(currentUser.id).toLowerCase().trim() === cleanOwner)
        );
    }, [currentProject, currentUser]);

    const handleOpenEditProject = () => {
        if (!canManageProject || !currentProject) return;
        setIsEditProjectModalOpen(true);
    };

    const handleProjectUpdated = (updatedProject) => {
        client.setQueryData(taskQueryKey, (old) => {
            if (!old || !old.projects) return old;
            const updatedProjects = old.projects.map((proj) => {
                if (String(proj.id) !== String(updatedProject.id)) return proj;
                return { ...proj, ...updatedProject };
            });
            return { ...old, projects: updatedProjects };
        });
    };

    const handleOpenGlobalMembers = () => {
        if (!canManageProject) return;
        setModalConfig({
            isOpen: true,
            title: 'Edit Members',
            users: globalUsers,
            loading: globalUsers.length === 0,
            isEditMode: true
        });
        if (globalUsers.length === 0) {
            fetchGlobalUsers();
        }
    };

    const handleOpenProjectUsers = (users, projectTitle) => {
        setModalConfig({
            isOpen: true,
            title: `${projectTitle || 'Project'} USERS:`,
            users: users || [],
            loading: false,
            isEditMode: false
        });
    };

    // Add or remove user from the current project via PUT /api/users/{ID}
    const handleToggleMember = async (user, isCurrentlyInProject) => {
        if (!canManageProject || !currentProject || !currentProject.id) return;

        // Prevent removing the project owner
        const ownerIdentifier = typeof currentProject.owner === 'object' && currentProject.owner !== null
            ? (currentProject.owner.username || currentProject.owner.id || currentProject.owner.name || currentProject.owner.fullname || '')
            : String(currentProject.owner || '');
        const o = ownerIdentifier.toLowerCase().trim();
        const isOwnerUser = o && (
            (user.username && user.username.toLowerCase().trim() === o) ||
            (user.fullname && user.fullname.toLowerCase().trim() === o) ||
            (user.name && user.name.toLowerCase().trim() === o) ||
            (user.id && String(user.id).toLowerCase().trim() === o)
        );
        if (isCurrentlyInProject && isOwnerUser) {
            return;
        }

        setActionLoadingId(String(user.id));
        try {
            // 1. Get user details from GET /api/users/{ID}
            const userRes = await request.get(`/api/users/${user.id}`);
            const userData = userRes?.data || userRes;
            const existingProjects = (userData && Array.isArray(userData.projects) ? userData.projects : [])
                .map(p => typeof p === 'object' && p !== null ? (p.id || p.projectId) : p);

            let updatedProjects;
            const pIdNum = !isNaN(Number(currentProject.id)) ? Number(currentProject.id) : currentProject.id;

            if (isCurrentlyInProject) {
                // Remove project from user's projects list
                updatedProjects = existingProjects.filter(pId => String(pId) !== String(currentProject.id));
            } else {
                // Append project ID to user's projects list
                if (!existingProjects.some(pId => String(pId) === String(currentProject.id))) {
                    updatedProjects = [...existingProjects, pIdNum];
                } else {
                    updatedProjects = existingProjects;
                }
            }

            // 2. PUT /api/users/{ID} with updated projects list
            await request.put(`/api/users/${user.id}`, {
                projects: updatedProjects
            });

            // 3. Update current project's users in query cache
            client.setQueryData(taskQueryKey, (old) => {
                if (!old || !old.projects) return old;
                const updatedProjectsList = old.projects.map(proj => {
                    if (String(proj.id) !== String(currentProject.id)) return proj;
                    let currentUsers = proj.users || [];
                    let newUsers;
                    if (isCurrentlyInProject) {
                        newUsers = currentUsers.filter(u => String(u.id) !== String(user.id));
                    } else {
                        if (!currentUsers.some(u => String(u.id) === String(user.id))) {
                            newUsers = [...currentUsers, user];
                        } else {
                            newUsers = currentUsers;
                        }
                    }
                    return { ...proj, users: newUsers };
                });
                return { ...old, projects: updatedProjectsList };
            });

            // 4. Send notification for adding/removing project member
            sendMemberChangeNotification({
                currentProject,
                currentUser,
                targetUser: user,
                isAdd: !isCurrentlyInProject
            });
        } catch (err) {
            console.error(`Failed to update project membership for user ${user.id}:`, err);
        } finally {
            setActionLoadingId(null);
        }
    };

    const currentProjectUserIds = (currentProject?.users || []).map(u => String(u.id));
    const activeFlightKey = activeProjectId ? `${loadEpoch}:${String(activeProjectId)}` : null;
    const isSelectedProjectFailed = Boolean(
        !loading &&
        !isUnauthorized &&
        activeProjectId &&
        !currentProject &&
        activeFlightKey &&
        failedProjectIds[activeFlightKey]
    );
    const isSelectedProjectLoading = Boolean(
        !loading &&
        !isUnauthorized &&
        activeProjectId &&
        !currentProject &&
        !isSelectedProjectFailed
    );

    return (
        <div className={`tasks-page-wrapper${isDark ? ' dark-mode' : ''}`}>
            {/* Top Navigation Bar Component */}
            <div id="navbar-root">
                <NavBar
                    userId={currentUser.id}
                    fullName={currentUser.fullname}
                    userName={currentUser.username}
                    userImg={currentUser.image}
                    theme={isDark ? 'dark' : 'light'}
                />
            </div>

            {/* Universal Notification Toast */}
            <Notification toast={toast} onClose={() => setToast(null)} />

            {/* Page Content Container */}
            <div className="page-container">
                <TasksHeader
                    searchQuery={searchQuery}
                    onSearchChange={setSearchQuery}
                    isSortActive={isSortActive}
                    onSortButtonClick={handleSortButtonClick}
                />

                {/* Sort By Modal */}
                <SortTasksModal
                    key={sortModalResetKey}
                    isOpen={isSortModalOpen}
                    onClose={() => setIsSortModalOpen(false)}
                    onApplySort={handleApplySort}
                    users={globalUsers && globalUsers.length > 0 ? globalUsers : (currentProject?.users || [])}
                    loadingUsers={loadingGlobalUsers}
                    onEnsureUsersLoaded={handleEnsureUsersLoaded}
                />

                {/* Error or Timeout State with Centered Reload Button */}
                {showTasksReload ? (
                    <div className="tasks-reload-center-box">
                        <ReloadButton onReload={onTasksReloadClick} isLoading={isTasksReloading} title="Reload tasks" />
                    </div>
                ) : loading ? (
                    <TaskSkeleton tasksPerColumn={2} />
                ) : isUnauthorized ? (
                    <div className="tasks-reload-center-box" style={{ minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <div style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            textAlign: 'center',
                            padding: '40px 20px',
                            fontFamily: "'GothamSSm', Helvetica Neue, Calibri, sans-serif"
                        }}>
                            <h2 style={{
                                fontSize: '26px',
                                fontWeight: 700,
                                color: isDark ? '#ffffff' : '#111111',
                                marginBottom: '10px',
                                letterSpacing: '-0.3px'
                            }}>
                                Unable to access project
                            </h2>
                            <p style={{
                                fontSize: '15px',
                                color: isDark ? '#9da0a5' : '#666666',
                                maxWidth: '420px',
                                lineHeight: '1.5'
                            }}>
                                You are not affiliated with this project.
                            </p>
                        </div>
                    </div>
                ) : isSelectedProjectFailed ? (
                    <div className="tasks-reload-center-box">
                        <ReloadButton
                            onReload={() => loadSingleProject(activeProjectId, loadEpoch)}
                            isLoading={false}
                            title="Reload project tasks"
                        />
                    </div>
                ) : isSelectedProjectLoading ? (
                    <TaskSkeleton
                        tasksPerColumn={2}
                        onPrevProject={handlePrevProject}
                        onNextProject={handleNextProject}
                    />
                ) : (
                    <React.Fragment>
                        {/* 4 Status Column Cards with Sideways Scrollbar & Vertical Scrollbars */}
                        <KanbanBoard
                            currentProject={currentProject}
                            searchQuery={searchQuery}
                            activeSortFilter={activeSortFilter}
                            onTaskAction={handleTaskAction}
                            onTaskClick={setSelectedTask}
                            onTaskDrop={handleTaskDrop}
                        />

                        {/* Current Project Card & Switch Buttons */}
                        <CurrentProjectSection
                            currentProject={currentProject}
                            onPrevProject={handlePrevProject}
                            onNextProject={handleNextProject}
                            onOpenProjectUsers={handleOpenProjectUsers}
                        />

                        {/* Bottom Action Footer */}
                        <NewTaskFooter
                            onOpenEditProject={handleOpenEditProject}
                            onOpenMembers={handleOpenGlobalMembers}
                            currentProjectId={currentProject?.id}
                            canManageProject={canManageProject}
                        />

                        {/* Edit Project Modal (Owner / ADMIN / GOD only) */}
                        <EditProjectModal
                            isOpen={isEditProjectModalOpen}
                            project={currentProject}
                            onClose={() => setIsEditProjectModalOpen(false)}
                            onProjectUpdated={handleProjectUpdated}
                            users={globalUsers && globalUsers.length > 0 ? globalUsers : (currentProject?.users || [])}
                            loadingUsers={loadingGlobalUsers}
                            onEnsureUsersLoaded={handleEnsureUsersLoaded}
                            onShowToast={(msg, type) => setToast({ message: msg, type })}
                        />

                        {/* Task Detail Prompt Modal (Reference Image) */}
                        <TaskDetailModal
                            task={selectedTask}
                            onClose={() => setSelectedTask(null)}
                            onTaskUpdated={handleTaskUpdated}
                            users={globalUsers && globalUsers.length > 0 ? globalUsers : (currentProject?.users || [])}
                            currentUser={currentUser}
                            onShowToast={(msg, type) => setToast({ message: msg, type })}
                        />

                        {/* Users Prompt Modal (Global Edit Mode or Project Involved Users View) */}
                        <GlobalUsersModal
                            isOpen={modalConfig.isOpen}
                            onClose={() => setModalConfig(prev => ({ ...prev, isOpen: false }))}
                            users={modalConfig.users}
                            loading={modalConfig.loading}
                            title={modalConfig.title}
                            projectUserIds={currentProjectUserIds}
                            isEditMode={modalConfig.isEditMode}
                            onToggleMember={handleToggleMember}
                            actionLoadingId={actionLoadingId}
                            projectOwner={currentProject?.owner}
                        />
                    </React.Fragment>
                )}
            </div>
        </div>
    );
}

// Main Task / Kanban Page Component
function Task() {
    return <TaskContent />;
}

export default Task;
