import { invoke } from "@tauri-apps/api/core";

type Priority = "low" | "medium" | "high" | "urgent";

type Task = {
  id: string;
  title: string;
  deadline: string;
  priority: Priority;
  note: string;
  done: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

type Store = {
  active: Task[];
  history: Task[];
};

const priorityMeta: Record<Priority, { label: string; rank: number }> = {
  urgent: { label: "紧急", rank: 0 },
  high: { label: "高", rank: 1 },
  medium: { label: "中", rank: 2 },
  low: { label: "低", rank: 3 },
};

let store: Store = { active: [], history: [] };
let editingId: string | null = null;
let historyVisible = false;

const titleInput = mustQuery<HTMLInputElement>("#title-input");
const deadlineInput = mustQuery<HTMLInputElement>("#deadline-input");
const priorityInput = mustQuery<HTMLSelectElement>("#priority-input");
const noteInput = mustQuery<HTMLTextAreaElement>("#note-input");
const form = mustQuery<HTMLFormElement>("#task-form");
const submitButton = mustQuery<HTMLButtonElement>("#submit-button");
const cancelEditButton = mustQuery<HTMLButtonElement>("#cancel-edit-button");
const activeList = mustQuery<HTMLElement>("#active-list");
const historyList = mustQuery<HTMLElement>("#history-list");
const historyToggle = mustQuery<HTMLButtonElement>("#history-toggle");
const historyCount = mustQuery<HTMLElement>("#history-count");
const summary = mustQuery<HTMLElement>("#summary");
const statusEl = mustQuery<HTMLElement>("#status");

function mustQuery<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing element: ${selector}`);
  }
  return element;
}

function todayString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function createId(): string {
  return `${Date.now().toString(36)}-${crypto.randomUUID()}`;
}

function getDayDiff(deadline: string): number {
  const [year, month, day] = deadline.split("-").map(Number);
  const target = new Date(year, month - 1, day);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

function formatCountdown(task: Task): string {
  if (task.done) {
    return "已完成";
  }

  const diff = getDayDiff(task.deadline);
  if (diff === 0) {
    return "今天";
  }
  if (diff > 0) {
    return `剩余 ${diff} 天`;
  }
  return `已逾期 ${Math.abs(diff)} 天`;
}

function sortActive(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    const priorityDiff = priorityMeta[a.priority].rank - priorityMeta[b.priority].rank;
    if (priorityDiff !== 0) {
      return priorityDiff;
    }
    const deadlineDiff = a.deadline.localeCompare(b.deadline);
    if (deadlineDiff !== 0) {
      return deadlineDiff;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}

async function loadStore(): Promise<void> {
  try {
    store = await invoke<Store>("load_store");
  } catch (error) {
    setStatus(String(error), true);
  }
  render();
}

async function persist(): Promise<void> {
  await invoke("save_store", { store });
}

function setStatus(message: string, isError = false): void {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

async function saveAndRender(message: string): Promise<void> {
  try {
    await persist();
    render();
    setStatus(message);
  } catch (error) {
    setStatus(String(error), true);
  }
}

function resetForm(): void {
  editingId = null;
  form.reset();
  deadlineInput.value = todayString();
  priorityInput.value = "medium";
  submitButton.textContent = "添加";
  cancelEditButton.hidden = true;
}

function render(): void {
  const sortedActive = sortActive(store.active);
  summary.textContent = `${sortedActive.length} 件`;
  historyCount.textContent = String(store.history.length);
  activeList.innerHTML = "";
  historyList.innerHTML = "";
  historyList.hidden = !historyVisible;

  if (sortedActive.length === 0) {
    activeList.append(emptyState("当前没有待办"));
  } else {
    for (const task of sortedActive) {
      activeList.append(renderTask(task, false));
    }
  }

  if (historyVisible) {
    if (store.history.length === 0) {
      historyList.append(emptyState("历史记录为空"));
    } else {
      for (const task of [...store.history].sort((a, b) => {
        return (b.completedAt ?? "").localeCompare(a.completedAt ?? "");
      })) {
        historyList.append(renderTask(task, true));
      }
    }
  }
}

function emptyState(text: string): HTMLElement {
  const element = document.createElement("p");
  element.className = "empty-state";
  element.textContent = text;
  return element;
}

function renderTask(task: Task, isHistory: boolean): HTMLElement {
  const item = document.createElement("article");
  item.className = `task-card priority-${task.priority}`;
  if (getDayDiff(task.deadline) < 0 && !task.done) {
    item.classList.add("overdue");
  }

  const main = document.createElement("div");
  main.className = "task-main";

  const title = document.createElement("h2");
  title.textContent = task.title;

  const meta = document.createElement("div");
  meta.className = "task-meta";
  meta.append(
    badge(priorityMeta[task.priority].label, "priority-badge"),
    badge(task.deadline, "date-badge"),
    badge(formatCountdown(task), "countdown-badge"),
  );

  main.append(title, meta);

  if (task.note.trim()) {
    const note = document.createElement("p");
    note.className = "task-note";
    note.textContent = task.note;
    main.append(note);
  }

  const actions = document.createElement("div");
  actions.className = "task-actions";

  if (isHistory) {
    actions.append(
      actionButton("恢复", () => restoreTask(task.id)),
      actionButton("删除", () => deleteHistoryTask(task.id), "danger"),
    );
  } else {
    actions.append(
      actionButton("完成", () => completeTask(task.id)),
      actionButton("编辑", () => startEdit(task.id), "ghost"),
      actionButton("删除", () => deleteActiveTask(task.id), "danger"),
    );
  }

  item.append(main, actions);
  return item;
}

function badge(text: string, className: string): HTMLElement {
  const element = document.createElement("span");
  element.className = `badge ${className}`;
  element.textContent = text;
  return element;
}

function actionButton(
  text: string,
  onClick: () => void | Promise<void>,
  variant = "",
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  if (variant) {
    button.className = variant;
  }
  button.addEventListener("click", () => {
    void onClick();
  });
  return button;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();

  const title = titleInput.value.trim();
  const deadline = deadlineInput.value;
  const priority = priorityInput.value as Priority;
  const note = noteInput.value.trim();

  if (!title || !deadline) {
    setStatus("请填写任务名和 DDL", true);
    return;
  }

  const now = new Date().toISOString();

  if (editingId) {
    const task = store.active.find((item) => item.id === editingId);
    if (!task) {
      resetForm();
      setStatus("编辑的任务不存在", true);
      return;
    }
    task.title = title;
    task.deadline = deadline;
    task.priority = priority;
    task.note = note;
    task.updatedAt = now;
    void saveAndRender("已更新");
  } else {
    store.active.push({
      id: createId(),
      title,
      deadline,
      priority,
      note,
      done: false,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    });
    void saveAndRender("已添加");
  }

  resetForm();
});

cancelEditButton.addEventListener("click", () => {
  resetForm();
  setStatus("已取消编辑");
});

historyToggle.addEventListener("click", () => {
  historyVisible = !historyVisible;
  render();
});

function startEdit(id: string): void {
  const task = store.active.find((item) => item.id === id);
  if (!task) {
    return;
  }
  editingId = id;
  titleInput.value = task.title;
  deadlineInput.value = task.deadline;
  priorityInput.value = task.priority;
  noteInput.value = task.note;
  submitButton.textContent = "保存";
  cancelEditButton.hidden = false;
  titleInput.focus();
}

async function completeTask(id: string): Promise<void> {
  const index = store.active.findIndex((task) => task.id === id);
  if (index === -1) {
    return;
  }
  const [task] = store.active.splice(index, 1);
  const now = new Date().toISOString();
  task.done = true;
  task.updatedAt = now;
  task.completedAt = now;
  store.history.unshift(task);
  await saveAndRender("已归档到历史");
}

async function restoreTask(id: string): Promise<void> {
  const index = store.history.findIndex((task) => task.id === id);
  if (index === -1) {
    return;
  }
  const [task] = store.history.splice(index, 1);
  task.done = false;
  task.completedAt = null;
  task.updatedAt = new Date().toISOString();
  store.active.push(task);
  await saveAndRender("已恢复到当前任务");
}

async function deleteActiveTask(id: string): Promise<void> {
  store.active = store.active.filter((task) => task.id !== id);
  if (editingId === id) {
    resetForm();
  }
  await saveAndRender("已删除");
}

async function deleteHistoryTask(id: string): Promise<void> {
  store.history = store.history.filter((task) => task.id !== id);
  await saveAndRender("已从历史删除");
}

resetForm();
void loadStore();
