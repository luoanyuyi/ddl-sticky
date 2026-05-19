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

type AppSettings = {
  fontSize: number;
  autoStart: boolean;
};

const priorityMeta: Record<Priority, { label: string; rank: number }> = {
  urgent: { label: "紧急", rank: 0 },
  high: { label: "高", rank: 1 },
  medium: { label: "中", rank: 2 },
  low: { label: "低", rank: 3 },
};

let store: Store = { active: [], history: [] };
let settings: AppSettings = { fontSize: 14, autoStart: false };
let editingId: string | null = null;
let historyVisible = false;
let calendarBase = new Date();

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
const statusEl = mustQuery<HTMLElement>("#status");
const tasksView = mustQuery<HTMLElement>("#tasks-view");
const calendarView = mustQuery<HTMLElement>("#calendar-view");
const settingsView = mustQuery<HTMLElement>("#settings-view");
const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab-button"));
const calendarTitle = mustQuery<HTMLElement>("#calendar-title");
const calendarGrid = mustQuery<HTMLElement>("#calendar-grid");
const prevMonthButton = mustQuery<HTMLButtonElement>("#prev-month-button");
const nextMonthButton = mustQuery<HTMLButtonElement>("#next-month-button");
const autoStartInput = mustQuery<HTMLInputElement>("#auto-start-input");
const fontSizeInput = mustQuery<HTMLInputElement>("#font-size-input");

function mustQuery<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing element: ${selector}`);
  }
  return element;
}

function todayString(): string {
  const now = new Date();
  return toDateInputValue(now);
}

function toDateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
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

async function loadData(): Promise<void> {
  try {
    store = await invoke<Store>("load_store");
    settings = await invoke<AppSettings>("load_settings");
  } catch (error) {
    setStatus(String(error), true);
  }

  applySettings();
  renderAll();
}

async function persistStore(): Promise<void> {
  await invoke("save_store", { store });
}

async function persistSettings(): Promise<void> {
  await invoke("save_settings", { settings });
}

function setStatus(message: string, isError = false): void {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

async function saveAndRender(message: string): Promise<void> {
  try {
    await persistStore();
    renderTasks();
    setStatus(message);
  } catch (error) {
    setStatus(String(error), true);
  }
}

function applySettings(): void {
  document.documentElement.style.setProperty("--app-font-size", `${settings.fontSize}px`);
  autoStartInput.checked = settings.autoStart;
  fontSizeInput.value = String(settings.fontSize);
}

function resetForm(): void {
  editingId = null;
  form.reset();
  deadlineInput.value = todayString();
  priorityInput.value = "medium";
  dialogTitle.textContent = "添加";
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
  dialogTitle.textContent = "编辑";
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

function switchView(view: "tasks" | "calendar" | "settings"): void {
  tasksView.classList.toggle("view-active", view === "tasks");
  calendarView.classList.toggle("view-active", view === "calendar");
  settingsView.classList.toggle("view-active", view === "settings");

  tabButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.view === view);
  });

  if (view === "calendar") {
    renderCalendar();
  }
}

function renderTasks(): void {
  const sortedActive = sortActive(store.active);
  activeList.innerHTML = "";
  historyList.innerHTML = "";
  historyList.hidden = !historyVisible;
  historyToggleLabel.textContent = historyVisible ? "收起" : "展开";

  if (sortedActive.length === 0) {
    activeList.append(emptyState("没有待办"));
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
    historyList.append(emptyState("暂无已完成"));
  } else {
    for (const task of history) {
      historyList.append(renderHistoryTask(task));
    }
  }
}

function renderAll(): void {
  renderTasks();
  renderCalendar();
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
    void completeTask(task.id, item);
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
  content.addEventListener("click", () => openEditDialog(task.id));

  const titleLine = document.createElement("span");
  titleLine.className = "task-title";
  titleLine.textContent = task.title;

  const meta = document.createElement("span");
  meta.className = "task-meta";
  meta.append(textBadge("已完成", "countdown-pill"), textBadge(task.deadline, "date-pill"));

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

function renderCalendar(): void {
  const year = calendarBase.getFullYear();
  const month = calendarBase.getMonth();
  const monthLabel = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
  }).format(calendarBase);
  calendarTitle.textContent = monthLabel;
  calendarGrid.innerHTML = "";

  const firstDay = new Date(year, month, 1);
  const offset = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const currentMap = new Map<string, number>();

  for (const task of store.active) {
    currentMap.set(task.deadline, (currentMap.get(task.deadline) ?? 0) + 1);
  }
  for (const task of store.history) {
    currentMap.set(task.deadline, (currentMap.get(task.deadline) ?? 0) + 1);
  }

  for (let i = 0; i < offset; i += 1) {
    calendarGrid.append(blankDay());
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, month, day);
    const key = toDateInputValue(date);
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "day-cell";
    cell.innerHTML = `<span>${day}</span><small>${currentMap.get(key) ?? ""}</small>`;
    if (key === todayString()) {
      cell.classList.add("today");
    }
    if (currentMap.has(key)) {
      cell.classList.add("has-task");
    }
    calendarGrid.append(cell);
  }
}

function blankDay(): HTMLElement {
  const element = document.createElement("div");
  element.className = "day-cell blank";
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
      setStatus("任务不存在", true);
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
  renderTasks();
});

tabButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const view = button.dataset.view as "tasks" | "calendar" | "settings";
    switchView(view);
  });
});

prevMonthButton.addEventListener("click", () => {
  calendarBase = new Date(calendarBase.getFullYear(), calendarBase.getMonth() - 1, 1);
  renderCalendar();
});

nextMonthButton.addEventListener("click", () => {
  calendarBase = new Date(calendarBase.getFullYear(), calendarBase.getMonth() + 1, 1);
  renderCalendar();
});

autoStartInput.addEventListener("change", () => {
  settings.autoStart = autoStartInput.checked;
  void persistSettings().catch((error) => setStatus(String(error), true));
});

fontSizeInput.addEventListener("input", () => {
  settings.fontSize = Number(fontSizeInput.value);
  document.documentElement.style.setProperty("--app-font-size", `${settings.fontSize}px`);
});

fontSizeInput.addEventListener("change", () => {
  void persistSettings().catch((error) => setStatus(String(error), true));
});

async function completeTask(id: string, row: HTMLElement): Promise<void> {
  row.classList.add("finishing");
  await animateOut(row);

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

function animateOut(row: HTMLElement): Promise<void> {
  row.classList.add("task-completing");
  return new Promise((resolve) => {
    window.setTimeout(() => {
      row.classList.remove("task-completing");
      resolve();
    }, 260);
  });
}

async function snapIfNeeded(): Promise<void> {
  try {
    await invoke("snap_to_edge");
  } catch {
    // ignore snapping errors for now
  }
}

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && dialog.open) {
    closeDialog();
  }
});

window.addEventListener("pointerup", () => {
  void snapIfNeeded();
});

resetForm();
void loadData();
