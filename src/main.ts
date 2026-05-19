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

const addButton = mustQuery<HTMLButtonElement>("#add-button");
const dialog = mustQuery<HTMLDialogElement>("#task-dialog");
const dialogTitle = mustQuery<HTMLElement>("#dialog-title");
const closeDialogButton = mustQuery<HTMLButtonElement>("#close-dialog-button");
const titleInput = mustQuery<HTMLInputElement>("#title-input");
const deadlineInput = mustQuery<HTMLInputElement>("#deadline-input");
const priorityInput = mustQuery<HTMLSelectElement>("#priority-input");
const noteInput = mustQuery<HTMLTextAreaElement>("#note-input");
const form = mustQuery<HTMLFormElement>("#task-form");
const deleteEditButton = mustQuery<HTMLButtonElement>("#delete-edit-button");
const activeList = mustQuery<HTMLElement>("#active-list");
const historyList = mustQuery<HTMLElement>("#history-list");
const historyToggle = mustQuery<HTMLButtonElement>("#history-toggle");
const historyToggleLabel = mustQuery<HTMLElement>("#history-toggle-label");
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
    return `${diff} 天`;
  }
  return `逾期 ${Math.abs(diff)} 天`;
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
  dialogTitle.textContent = "添加任务";
  deleteEditButton.hidden = true;
}

function openCreateDialog(): void {
  resetForm();
  dialog.showModal();
  titleInput.focus();
}

function openEditDialog(id: string): void {
  const task = store.active.find((item) => item.id === id);
  if (!task) {
    return;
  }

  editingId = id;
  dialogTitle.textContent = "编辑任务";
  titleInput.value = task.title;
  deadlineInput.value = task.deadline;
  priorityInput.value = task.priority;
  noteInput.value = task.note;
  deleteEditButton.hidden = false;
  dialog.showModal();
  titleInput.focus();
}

function closeDialog(): void {
  dialog.close();
  resetForm();
}

function render(): void {
  const sortedActive = sortActive(store.active);
  summary.textContent = `${sortedActive.length} 件`;
  historyCount.textContent = String(store.history.length);
  historyToggleLabel.textContent = historyVisible ? "收起" : "展开";
  activeList.innerHTML = "";
  historyList.innerHTML = "";
  historyList.hidden = !historyVisible;

  if (sortedActive.length === 0) {
    activeList.append(emptyState("没有待办。点击右上角 + 添加。"));
  } else {
    for (const task of sortedActive) {
      activeList.append(renderActiveTask(task));
    }
  }

  if (!historyVisible) {
    return;
  }

  const history = [...store.history].sort((a, b) => {
    return (b.completedAt ?? "").localeCompare(a.completedAt ?? "");
  });

  if (history.length === 0) {
    historyList.append(emptyState("暂无已完成任务"));
  } else {
    for (const task of history) {
      historyList.append(renderHistoryTask(task));
    }
  }
}

function emptyState(text: string): HTMLElement {
  const element = document.createElement("p");
  element.className = "empty-state";
  element.textContent = text;
  return element;
}

function renderActiveTask(task: Task): HTMLElement {
  const item = document.createElement("article");
  item.className = `task-row priority-${task.priority}`;
  if (getDayDiff(task.deadline) < 0) {
    item.classList.add("overdue");
  }

  const checkbox = document.createElement("button");
  checkbox.type = "button";
  checkbox.className = "check-button";
  checkbox.setAttribute("aria-label", `完成 ${task.title}`);
  checkbox.addEventListener("click", (event) => {
    event.stopPropagation();
    void completeTask(task.id);
  });

  const content = document.createElement("button");
  content.type = "button";
  content.className = "task-content";
  content.addEventListener("click", () => openEditDialog(task.id));

  const titleLine = document.createElement("span");
  titleLine.className = "task-title";
  titleLine.textContent = task.title;

  const meta = document.createElement("span");
  meta.className = "task-meta";
  meta.append(
    textBadge(priorityMeta[task.priority].label, "priority-pill"),
    textBadge(task.deadline, "date-pill"),
    textBadge(formatCountdown(task), "countdown-pill"),
  );

  content.append(titleLine, meta);
  item.append(checkbox, content);
  return item;
}

function renderHistoryTask(task: Task): HTMLElement {
  const item = document.createElement("article");
  item.className = "task-row history-row";

  const checkbox = document.createElement("button");
  checkbox.type = "button";
  checkbox.className = "check-button checked";
  checkbox.setAttribute("aria-label", `恢复 ${task.title}`);
  checkbox.addEventListener("click", (event) => {
    event.stopPropagation();
    void restoreTask(task.id);
  });

  const content = document.createElement("button");
  content.type = "button";
  content.className = "task-content";

  const titleLine = document.createElement("span");
  titleLine.className = "task-title";
  titleLine.textContent = task.title;

  const meta = document.createElement("span");
  meta.className = "task-meta";
  meta.append(
    textBadge("已完成", "countdown-pill"),
    textBadge(task.deadline, "date-pill"),
  );

  content.append(titleLine, meta);
  item.append(checkbox, content);
  return item;
}

function textBadge(text: string, className: string): HTMLElement {
  const element = document.createElement("span");
  element.className = `pill ${className}`;
  element.textContent = text;
  return element;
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
      closeDialog();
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

  closeDialog();
});

addButton.addEventListener("click", openCreateDialog);
closeDialogButton.addEventListener("click", closeDialog);
dialog.addEventListener("close", resetForm);

deleteEditButton.addEventListener("click", () => {
  if (editingId) {
    void deleteActiveTask(editingId);
  }
  closeDialog();
});

historyToggle.addEventListener("click", () => {
  historyVisible = !historyVisible;
  render();
});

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
  await saveAndRender("已完成");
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
  await saveAndRender("已恢复");
}

async function deleteActiveTask(id: string): Promise<void> {
  store.active = store.active.filter((task) => task.id !== id);
  await saveAndRender("已删除");
}

resetForm();
void loadStore();
