import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { BlackHoleCanvas } from "../components/orb/BlackHoleCanvas";
import { useSettingsStore } from "../stores/settingsStore";
import { useTaskStore } from "../stores/taskStore";
import { backend, commandError } from "../services/backend";
import type { Quadrant, Task, TaskStatus } from "../types/task";
import { quadrantLabels } from "../utils/quadrant";

const QUADRANTS: Quadrant[] = ["q1", "q2", "q3", "q4"];
const SCENE_TRANSITION_MS = 720;
type SceneTransition = "idle" | "expanding" | "collapsing";
const statusLabels: Record<TaskStatus, string> = {
  todo: "待办",
  doing: "进行中",
  blocked: "阻塞",
  done: "完成",
  archived: "归档",
};

interface TaskDragSession {
  task: Task;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  target: Quadrant | null;
}
const isQuadrant = (value: string | undefined): value is Quadrant =>
  value !== undefined && QUADRANTS.includes(value as Quadrant);

// In-memory drafts survive switching quadrants and collapsing the window.
// No draft is written to SQLite or to browser storage before submission.
type Draft = { title: string; description: string; tagText?: string; removedTags?: string[] };
const Drafts = createContext<{
  values: Record<string, Draft>;
  set: React.Dispatch<React.SetStateAction<Record<string, Draft>>>;
} | null>(null);

function useDraft(key: string, initial: Draft) {
  const context = useContext(Drafts);
  if (!context) throw new Error("缺少任务草稿上下文");
  const value = context.values[key] ?? initial;
  const change = (patch: Partial<Draft>) => context.set((prev) => ({
    ...prev, [key]: { ...(prev[key] ?? initial), ...patch },
  }));
  const clear = () => context.set((prev) => {
    const next = { ...prev };
    delete next[key];
    return next;
  });
  return { ...value, change, clear };
}

function InlineAdd({ quadrant, onDone }: { quadrant: Quadrant; onDone(): void }) {
  const createTask = useTaskStore((state) => state.createTask);
  const { title, change, clear } = useDraft("new-" + quadrant, { title: "", description: "" });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");

  const submit = async () => {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      setFailure("");
      await createTask({ title: title.trim(), quadrant });
      clear();
      onDone();
    } catch (error) {
      setFailure(commandError(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="gravity-add" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <input
        autoFocus
        aria-label={`${quadrantLabels[quadrant]}新增任务`}
        placeholder="输入任务，Enter 保存"
        disabled={saving}
        value={title}
        onChange={(event) => change({ title: event.target.value })}
        onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { clear(); onDone(); } }}
      />
      <button type="submit" aria-label="保存新增任务" disabled={saving || !title.trim()}>{saving ? "…" : "↵"}</button>
      {failure && <span role="alert" className="gravity-inline-error">{failure}</span>}
    </form>
  );
}

function InlineTaskEditor({ task, onClose }: { task: Task; onClose(): void }) {
  const updateTask = useTaskStore((state) => state.updateTask);
  const deleteTask = useTaskStore((state) => state.deleteTask);
  const { title, description, tagText = "", removedTags = [], change, clear } =
    useDraft("edit-" + task.id, { title: task.title, description: task.description });
  const keptTags = (task.tags ?? []).filter((tag) => !removedTags.includes(tag.id));
  const close = () => { clear(); onClose(); };

  const [busy, setBusy] = useState(false);
  const saveText = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle || busy) return;
    const extra = tagText.split(/[,，]/u).map((name) => name.trim()).filter(Boolean);
    const tagChange = removedTags.length || extra.length
      ? { tagNames: [...keptTags.map((tag) => tag.name), ...extra] }
      : {};
    if (cleanTitle === task.title && description === task.description && !tagChange.tagNames) {
      close();
      return;
    }
    setBusy(true);
    if (await updateTask(task.id, { title: cleanTitle, description, ...tagChange })) close();
    else setBusy(false);
  };
  const remove = async () => {
    if (busy || !window.confirm(`确定删除“${task.title}”吗？`)) return;
    setBusy(true);
    if (await deleteTask(task.id)) close();
    else setBusy(false);
  };

  return (
    <article
      className="gravity-card gravity-card-editing"
      aria-label={`编辑 ${task.title}`}
      onKeyDown={(event) => {
        if (busy || event.nativeEvent.isComposing) return;
        if (event.key === "Escape") { event.stopPropagation(); close(); }
        if (event.key === "Enter" && (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void saveText();
        }
      }}
    >
      <input autoFocus className="gravity-title-input" aria-label="任务标题" disabled={busy}
        value={title} onChange={(event) => change({ title: event.target.value })}/>
      <textarea aria-label="任务描述" placeholder="备注（可选）" rows={2} disabled={busy}
        value={description} onChange={(event) => change({ description: event.target.value })}/>
      <div className="gravity-tags">
        {keptTags.map((tag) => (
          <button type="button" key={tag.id} disabled={busy} aria-label={`移除标签 ${tag.name}`}
            onClick={() => change({ removedTags: [...removedTags, tag.id] })}>{tag.name} ×</button>
        ))}
        <input aria-label="任务标签" placeholder="添加标签，用逗号分隔" disabled={busy}
          value={tagText} onChange={(event) => change({ tagText: event.target.value })}/>
      </div>
      <div className="gravity-editor-actions">
        <button type="button" disabled={busy} className="gravity-delete" onClick={() => void remove()}>删除</button>
        <button type="button" disabled={busy || !title.trim()} className="gravity-save" onClick={() => void saveText()}>保存</button>
        <button type="button" disabled={busy} onClick={close}>取消</button>
      </div>
    </article>
  );
}

function GravityTaskCard({
  task,
  dragging,
  onEdit,
  onPointerDown,
  onPointerMove,
  onPointerEnd,
  onMouseDown,
}: {
  task: Task;
  dragging: boolean;
  onEdit(): void;
  onPointerDown(event: React.PointerEvent<HTMLElement>, task: Task): void;
  onPointerMove(event: React.PointerEvent<HTMLElement>): void;
  onPointerEnd(event: React.PointerEvent<HTMLElement>): void;
  onMouseDown(event: React.MouseEvent<HTMLElement>, task: Task): void;
}) {
  const completeTask = useTaskStore((state) => state.completeTask);
  const updateTask = useTaskStore((state) => state.updateTask);
  const done = task.status === "done";
  const toggle = () => done
    ? updateTask(task.id, { status: "todo", progress: 0, completedAt: null })
    : completeTask(task.id);
  return (
    <article
      className={`gravity-card status-${task.status}${dragging ? " is-dragging" : ""}`}
      tabIndex={0}
      aria-grabbed={dragging}
      aria-label={`${task.title}，${statusLabels[task.status]}`}
      onPointerDown={(event) => onPointerDown(event, task)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onMouseDown={(event) => onMouseDown(event, task)}
      onClick={(event) => { if (!(event.target as HTMLElement).closest("button")) onEdit(); }}
      onKeyDown={(event) => { if (event.target === event.currentTarget && event.key === "Enter") onEdit(); }}
    >
      <button
        type="button"
        className="gravity-check"
        aria-pressed={done}
        aria-label={`${done ? "恢复" : "完成"} ${task.title}`}
        onClick={(event) => { event.stopPropagation(); void toggle(); }}
      >{task.status === "done" ? "✓" : ""}</button>
      <div className="gravity-card-body" title={task.description || task.title}>
        <strong>{task.title}</strong>
        {task.description && <span>{task.description}</span>}
        {Boolean(task.tags?.length) && <span className="gravity-tag-names">{task.tags.map((tag) => "#" + tag.name).join("　")}</span>}
        {(task.status === "doing" || task.status === "blocked") && <span>{statusLabels[task.status]}</span>}
      </div>
    </article>
  );
}

function QuadrantZone({
  quadrant,
  tasks,
  adding,
  editingId,
  onAdd,
  onAddDone,
  onEdit,
  dropTarget,
  draggingId,
  onTaskPointerDown,
  onTaskPointerMove,
  onTaskPointerEnd,
  onTaskMouseDown,
}: {
  quadrant: Quadrant;
  tasks: Task[];
  adding: boolean;
  editingId: string | null;
  onAdd(): void;
  onAddDone(): void;
  onEdit(id: string | null): void;
  dropTarget: boolean;
  draggingId: string | null;
  onTaskPointerDown(event: React.PointerEvent<HTMLElement>, task: Task): void;
  onTaskPointerMove(event: React.PointerEvent<HTMLElement>): void;
  onTaskPointerEnd(event: React.PointerEvent<HTMLElement>): void;
  onTaskMouseDown(event: React.MouseEvent<HTMLElement>, task: Task): void;
}) {
  return (
    <section
      className={`gravity-quadrant gravity-${quadrant}${dropTarget ? " is-drop-target" : ""}`}
      data-quadrant={quadrant}
      aria-label={`${quadrant.toUpperCase()} ${quadrantLabels[quadrant]}`}
    >
      <header>
        <span><b>{quadrant.toUpperCase()}</b><em>{quadrantLabels[quadrant]}</em><small>{tasks.length}</small></span>
        <button type="button" aria-label={`在 ${quadrant.toUpperCase()} 新增任务`} onClick={onAdd} title="新增任务">＋</button>
      </header>
      <div className="gravity-task-list">
        {adding && <InlineAdd quadrant={quadrant} onDone={onAddDone}/>}
        {tasks.map((task) => editingId === task.id
          ? <InlineTaskEditor key={task.id} task={task} onClose={() => onEdit(null)}/>
          : <GravityTaskCard
              key={task.id}
              task={task}
              dragging={draggingId === task.id}
              onEdit={() => onEdit(task.id)}
              onPointerDown={onTaskPointerDown}
              onPointerMove={onTaskPointerMove}
              onPointerEnd={onTaskPointerEnd}
              onMouseDown={onTaskMouseDown}
            />) }
      </div>
    </section>
  );
}

export function OrbApp() {
  const nativeRuntime = "__TAURI_INTERNALS__" in window;
  const settings = useSettingsStore((state) => state.settings);
  const loadSettings = useSettingsStore((state) => state.load);
  const { tasks, error, loadAll, updateTask } = useTaskStore();
  const [expanded, setExpanded] = useState(() => {
    const persisted = sessionStorage.getItem("blackhole-scene-expanded");
    if (persisted !== null) return persisted === "1";
    if (!("__TAURI_INTERNALS__" in window)) return new URLSearchParams(location.search).get("compact") !== "1";
    return false;
  });
  const [sceneTransition, setSceneTransition] = useState<SceneTransition>("idle");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [addingQuadrant, setAddingQuadrant] = useState<Quadrant | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"全部" | "未完成" | "已完成">("全部");
  const search = useRef<HTMLInputElement>(null);
  const transitionLock = useRef(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const beginAdd = useCallback((quadrant: Quadrant) => {
    setEditingId(null);
    setQuery("");
    setFilter("全部");
    setAddingQuadrant(quadrant);
  }, []);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [taskDrag, setTaskDrag] = useState<TaskDragSession | null>(null);
  const down = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const taskDragRef = useRef<TaskDragSession | null>(null);
  const suppressEditUntil = useRef(0);

  useEffect(() => { void loadSettings(); void loadAll(); }, [loadAll, loadSettings]);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const cleanups = [
      listen("scene:expanded-changed", (event) => {
        if (transitionLock.current) return;
        const next = Boolean(event.payload);
        sessionStorage.setItem("blackhole-scene-expanded", next ? "1" : "0");
        setExpanded(next);
      }),
      listen("scene:quick-add", () => {
        sessionStorage.setItem("blackhole-scene-expanded", "1");
        setExpanded(true);
        beginAdd("q1");
      }),
    ];
    return () => { cleanups.forEach((cleanup) => void cleanup.then((fn) => fn())); };
  }, [beginAdd]);

  useEffect(() => {
    if (!expanded) return;
    const focusSearch = (event: KeyboardEvent) => {
      if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, [expanded]);

  const setSceneExpanded = async (next: boolean) => {
    if (transitionLock.current || next === expanded) return;
    if (!nativeRuntime) {
      flushSync(() => {
        setExpanded(next);
        setSceneTransition("idle");
      });
      return;
    }
    transitionLock.current = true;
    const transition: SceneTransition = next ? "expanding" : "collapsing";
    sessionStorage.setItem("blackhole-scene-expanded", next ? "1" : "0");
    if (next) {
      // Render the expanded DOM first, then ask Tauri to resize the transparent
      // window. The reverse path keeps the expanded surface alive until the
      // collapse animation has reached the event horizon.
      flushSync(() => {
        setExpanded(true);
        setSceneTransition(transition);
      });
      try {
        await backend.window("set_scene_expanded", { expanded: next });
      } catch (error) {
        flushSync(() => {
          setExpanded(false);
          setSceneTransition("idle");
        });
        transitionLock.current = false;
        throw error;
      }
      window.setTimeout(() => {
        setSceneTransition("idle");
        transitionLock.current = false;
      }, SCENE_TRANSITION_MS);
      return;
    } else {
      flushSync(() => setSceneTransition(transition));
    }
    window.setTimeout(() => {
      flushSync(() => {
        setExpanded(false);
        setSceneTransition("idle");
      });
      void backend.window("set_scene_expanded", { expanded: false }).finally(() => {
        transitionLock.current = false;
      });
    }, SCENE_TRANSITION_MS);
  };

  const visibleTasks = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return tasks.filter((task) => {
      if (task.status === "archived") return false;
      if (task.id === editingId) return true;
      if (filter === "已完成" && task.status !== "done") return false;
      if (filter === "未完成" && task.status === "done") return false;
      return !normalized || [task.title, task.description, ...(task.tags ?? []).map((tag) => tag.name)]
        .some((value) => value.toLocaleLowerCase().includes(normalized));
    });
  }, [query, tasks, filter, editingId]);

  const startTaskDrag = (event: React.PointerEvent<HTMLElement>, task: Task) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button,input,textarea")) return;
    const session: TaskDragSession = {
      task,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      target: null,
    };
    taskDragRef.current = session;
    setTaskDrag(session);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Some WebView2 / injected-input paths can fail pointer capture. The
      // root surface continues the same drag session in that case.
    }
  };

  const startTaskMouseDrag = (event: React.MouseEvent<HTMLElement>, task: Task) => {
    if (taskDragRef.current || event.button !== 0 || (event.target as HTMLElement).closest("button,input,textarea")) return;
    const session: TaskDragSession = {
      task,
      pointerId: -1,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      target: null,
    };
    taskDragRef.current = session;
    setTaskDrag(session);
  };

  const moveTaskDrag = (event: React.PointerEvent<HTMLElement>) => {
    const session = taskDragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
    if (!session.active && distance < 6) return;
    event.preventDefault();
    const zone = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-quadrant]");
    const value = zone?.dataset.quadrant;
    const next: TaskDragSession = {
      ...session,
      x: event.clientX,
      y: event.clientY,
      active: true,
      target: isQuadrant(value) ? value : null,
    };
    taskDragRef.current = next;
    setTaskDrag(next);
  };

  const moveTaskMouseDrag = (event: React.MouseEvent<HTMLElement>) => {
    const session = taskDragRef.current;
    if (!session || (event.buttons & 1) === 0) return;
    const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
    if (!session.active && distance < 6) return;
    event.preventDefault();
    const zone = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-quadrant]");
    const value = zone?.dataset.quadrant;
    const next: TaskDragSession = {
      ...session,
      x: event.clientX,
      y: event.clientY,
      active: true,
      target: isQuadrant(value) ? value : null,
    };
    taskDragRef.current = next;
    setTaskDrag(next);
  };

  const endTaskDrag = (event: React.PointerEvent<HTMLElement>) => {
    const session = taskDragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const releaseDistance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
    const releaseZone = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-quadrant]");
    const releaseValue = releaseZone?.dataset.quadrant;
    const releaseTarget = isQuadrant(releaseValue) ? releaseValue : null;
    const active = session.active || releaseDistance >= 6;
    const target = releaseTarget;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    taskDragRef.current = null;
    setTaskDrag(null);
    if (!active) return;
    suppressEditUntil.current = performance.now() + 300;
    if (target && target !== session.task.quadrant) {
      void updateTask(session.task.id, { quadrant: target });
    }
  };

  const endTaskMouseDrag = (event: React.MouseEvent<HTMLElement>) => {
    const session = taskDragRef.current;
    if (!session) return;
    const releaseDistance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
    const releaseZone = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-quadrant]");
    const releaseValue = releaseZone?.dataset.quadrant;
    const releaseTarget = isQuadrant(releaseValue) ? releaseValue : null;
    const active = session.active || releaseDistance >= 6;
    const target = releaseTarget;
    taskDragRef.current = null;
    setTaskDrag(null);
    if (!active) return;
    suppressEditUntil.current = performance.now() + 300;
    if (target && target !== session.task.quadrant) {
      void updateTask(session.task.id, { quadrant: target });
    }
  };

  const editTask = (id: string | null) => {
    if (id && performance.now() < suppressEditUntil.current) return;
    setAddingQuadrant(null);
    setEditingId(id);
  };

  const startMove = (event: React.PointerEvent) => {
    if (sceneTransition !== "idle") return;
    const target = event.target as HTMLElement;
    const blockedControl = target.closest("input,textarea,select,.gravity-quadrant,.gravity-toolbar")
      || (target.closest("button") && !target.closest(".gravity-core-button"));
    if (event.button !== 0 || blockedControl) return;
    down.current = { x: event.screenX, y: event.screenY };
    dragged.current = false;
  };
  const moveWindow = async (event: React.PointerEvent) => {
    if (!down.current || Math.hypot(event.screenX - down.current.x, event.screenY - down.current.y) <= 5) return;
    down.current = null;
    dragged.current = true;
    if ("__TAURI_INTERNALS__" in window) {
      const current = getCurrentWindow();
      await current.startDragging();
      const position = await current.outerPosition();
      await backend.window("save_orb_position", { x: position.x, y: position.y });
    }
  };

  return (
    <main
      className={`gravity-app ${expanded ? "is-expanded" : "is-collapsed"} ${sceneTransition !== "idle" ? `is-${sceneTransition}` : ""}`}
      data-scene-transition={sceneTransition}
      aria-busy={sceneTransition !== "idle"}
      aria-label="黑洞四象限任务空间"
      onPointerDown={startMove}
      onPointerMove={(event) => {
        if (taskDragRef.current) moveTaskDrag(event);
        else void moveWindow(event);
      }}
      onPointerUp={(event) => {
        if (taskDragRef.current) endTaskDrag(event);
        down.current = null;
      }}
      onPointerCancel={() => {
        taskDragRef.current = null;
        setTaskDrag(null);
        down.current = null;
      }}
      onMouseMove={(event) => {
        if (taskDragRef.current) moveTaskMouseDrag(event);
      }}
      onMouseUp={(event) => {
        if (taskDragRef.current) endTaskMouseDrag(event);
      }}
    >
      <BlackHoleCanvas
        expanded={expanded}
        quality={settings.renderQuality}
        lowPowerMode={settings.lowPowerMode}
        tasks={visibleTasks.map(({ id, title, quadrant, status }) => ({ id, title, quadrant, status }))}
        editingTaskId={editingId}
        onError={setRenderError}
      />

      {sceneTransition !== "idle" && <div className="gravity-collapse-field" aria-hidden="true" />}

      {renderError && <div className="gravity-render-error" role="alert"><strong>无法启动 WebGL2 黑洞</strong><span>{renderError}</span></div>}

      {!expanded && !renderError && (
        <button
          type="button"
          className="gravity-core-button"
          aria-label="展开黑洞四象限任务空间"
          onClick={() => { if (!dragged.current) void setSceneExpanded(true); dragged.current = false; }}
        ><span>进入任务引力场</span></button>
      )}

      {expanded && !renderError && (
        <>
          <header className="gravity-toolbar">
            <label>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/>
              </svg>
              <input ref={search} type="search" aria-label="搜索任务" placeholder="搜索任务、备注或标签"
                value={query} onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Escape") setQuery(""); }}/>
            </label>
            <div role="group" aria-label="按完成状态筛选">
              {(["全部", "未完成", "已完成"] as const).map((item) => (
                <button key={item} type="button" aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>
              ))}
            </div>
            <button type="button" className="gravity-collapse" aria-label="收起任务空间" title="收起任务空间"
              onClick={() => void setSceneExpanded(false)}>收起</button>
          </header>
          <Drafts.Provider value={{ values: drafts, set: setDrafts }}>
            <div className="gravity-quadrants">
              {QUADRANTS.map((quadrant) => (
                <QuadrantZone
                  key={quadrant}
                  quadrant={quadrant}
                  tasks={visibleTasks.filter((task) => task.quadrant === quadrant)}
                  adding={addingQuadrant === quadrant}
                  editingId={editingId}
                  onAdd={() => beginAdd(quadrant)}
                  onAddDone={() => setAddingQuadrant((active) => active === quadrant ? null : active)}
                  onEdit={editTask}
                  dropTarget={Boolean(taskDrag?.active && taskDrag.target === quadrant)}
                  draggingId={taskDrag?.active ? taskDrag.task.id : null}
                  onTaskPointerDown={startTaskDrag}
                  onTaskPointerMove={moveTaskDrag}
                  onTaskPointerEnd={endTaskDrag}
                  onTaskMouseDown={startTaskMouseDrag}
                />
              ))}
            </div>
          </Drafts.Provider>
          {taskDrag?.active && (
            <div
              className="gravity-drag-ghost"
              data-testid="task-drag-preview"
              style={{ left: taskDrag.x, top: taskDrag.y }}
            ><span>›</span>{taskDrag.task.title}</div>
          )}
          <div className="gravity-center-control" aria-hidden="true"/>
          <footer className="gravity-hint" aria-live="polite">
            {query.trim() && !visibleTasks.length ? "没有匹配的任务" : taskDrag?.active
              ? (taskDrag.target ? `松开放到「${quadrantLabels[taskDrag.target]}」` : "松开取消移动")
              : editingId ? "Ctrl + Enter 保存　·　Esc 取消"
              : addingQuadrant ? "Enter 保存　·　Esc 取消"
              : "点击任务编辑　·　拖动任务切换象限　·　Ctrl + F 搜索"}
          </footer>
          {error && <div className="gravity-data-error" role="alert">{error}</div>}
        </>
      )}
    </main>
  );
}


