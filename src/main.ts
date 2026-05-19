import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "./styles.css";

type Priority = "low" | "medium" | "high" | "urgent";
type BatteryTone = "calm" | "watch" | "urgent";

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

const priorityMeta: Record<Priority, { label: string; shortLabel: string; rank: number }> = {
  urgent: { label: "紧急", shortLabel: "急", rank: 0 },
  high: { label: "高", shortLabel: "高", rank: 1 },
  medium: { label: "中", shortLabel: "中", rank: 2 },
  low: { label: "低", shortLabel: "低", rank: 3 },
};

let store: Store = { active: [], history: [] };
let settings: AppSettings = { fontSize: 14, autoStart: false };
let editingId: string | null = null;
let calendarBase = new Date();
let selectedCalendarDate = todayString();

const addButton = mustQuery<HTMLButtonElement>("#add-button");
const calendarButton = mustQuery<HTMLButtonElement>("#calendar-button");
const dragZone = mustQuery<HTMLElement>("#drag-zone");
const hideWindowButton = mustQuery<HTMLButtonElement>("#hide-window-button");
const maximizeWindowButton = mustQuery<HTMLButtonElement>("#maximize-window-button");
const closeWindowButton = mustQuery<HTMLButtonElement>("#close-window-button");
const dialog = mustQuery<HTMLDialogElement>("#task-dialog");
const dialogTitle = mustQuery<HTMLElement>("#dialog-title");
const closeDialogButton = mustQuery<HTMLButtonElement>("#close-dialog-button");
const titleInput = mustQuery<HTMLInputElement>("#title-input");
const deadlineInput = mustQuery<HTMLInputElement>("#deadline-input");
const priorityInput = mustQuery<HTMLSelectElement>("#priority-input");
const form = mustQuery<HTMLFormElement>("#task-form");
const deleteEditButton = mustQuery<HTMLButtonElement>("#delete-edit-button");
const activeList = mustQuery<HTMLElement>("#active-list");
const statusEl = mustQuery<HTMLElement>("#status");
const calendarView = mustQuery<HTMLElement>("#calendar-view");
const closeCalendarButton = mustQuery<HTMLButtonElement>("#close-calendar-button");
const calendarTitle = mustQuery<HTMLElement>("#calendar-title");
const calendarGrid = mustQuery<HTMLElement>("#calendar-grid");
const selectedDateTitle = mustQuery<HTMLElement>("#selected-date-title");
const selectedDateList = mustQuery<HTMLElement>("#selected-date-list");
const prevMonthButton = mustQuery<HTMLButtonElement>("#prev-month-button");
const nextMonthButton = mustQuery<HTMLButtonElement>("#next-month-button");
const settingsDialog = mustQuery<HTMLDialogElement>("#settings-dialog");
const closeSettingsButton = mustQuery<HTMLButtonElement>("#close-settings-button");
const autoStartInput = mustQuery<HTMLInputElement>("#auto-start-input");
const fontSizeInput = mustQuery<HTMLInputElement>("#font-size-input");
const resetWindowButton = mustQuery<HTMLButtonElement>("#reset-window-button");

function mustQuery<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing element: ${selector}`);
  }
  return element;
}

function todayString(): string {
  return toDateInputValue(new Date());
}

function toDateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function createId(): string {
  return `${Date.now().toString(36)}-${crypto.randomUUID()}`;
}

function getDayDiff(deadline: string): number {
  return Math.round((parseDate(deadline).getTime() - startOfToday().getTime()) / 86_400_000);
}

function formatDateShort(deadline: string): string {
  const date = parseDate(deadline);
  const now = new Date();
  const monthDay = `${date.getMonth() + 1}.${date.getDate()}`;
  if (date.getFullYear() === now.getFullYear()) {
    return monthDay;
  }
  return `${String(date.getFullYear()).slice(-2)}.${monthDay}`;
}

function formatDaysText(deadline: string): { prefix: string; number: string; suffix: string } {
  const diff = getDayDiff(deadline);
  if (diff < 0) {
    return { prefix: "逾期", number: String(Math.abs(diff)), suffix: "天" };
  }
  return { prefix: "剩", number: String(diff), suffix: "天" };
}

function getDisplayState(task: Task): { percent: number; tone: BatteryTone } {
  const created = task.createdAt ? new Date(task.createdAt) : new Date();
  const createdDay = new Date(created.getFullYear(), created.getMonth(), created.getDate());
  const deadline = parseDate(task.deadline);
  const total = Math.max(1, deadline.getTime() - createdDay.getTime());
  const remaining = deadline.getTime() - startOfToday().getTime();
  const timePercent = Math.max(0, Math.min(100, Math.round((remaining / total) * 100)));
  const priorityPenalty: Record<Priority, number> = {
    urgent: 75,
    high: 40,
    medium: 12,
    low: 0,
  };
  const percent = Math.max(0, timePercent - priorityPenalty[task.priority]);
  const urgencyScore = Math.max(100 - percent, priorityPenalty[task.priority]);

  if (urgencyScore >= 70 || getDayDiff(task.deadline) < 0) {
    return { percent, tone: "urgent" };
  }
  if (urgencyScore >= 40) {
    return { percent, tone: "watch" };
  }
  return { percent, tone: "calm" };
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
  if (!message) {
    return;
  }

  window.setTimeout(() => {
    if (statusEl.textContent === message) {
      statusEl.textContent = "";
      statusEl.classList.remove("error");
    }
  }, 1800);
}

async function saveStoreAndRender(message: string): Promise<void> {
  try {
    await persistStore();
    renderAll();
    setStatus(message);
  } catch (error) {
    setStatus(String(error), true);
  }
}

function applySettings(): void {
  const safeFontSize = Math.min(18, Math.max(12, Number(settings.fontSize) || 14));
  settings.fontSize = safeFontSize;
  document.documentElement.style.setProperty("--app-font-size", `${safeFontSize}px`);
  autoStartInput.checked = Boolean(settings.autoStart);
  fontSizeInput.value = String(safeFontSize);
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
  deleteEditButton.hidden = false;
  dialog.showModal();
  titleInput.focus();
}

function closeDialog(): void {
  if (dialog.open) {
    dialog.close();
  }
  resetForm();
}

function renderAll(): void {
  renderTasks();
  renderCalendar();
  renderSelectedDate();
}

function renderTasks(): void {
  const sortedActive = sortActive(store.active);
  activeList.innerHTML = "";

  if (sortedActive.length === 0) {
    activeList.append(emptyState("没有待办"));
    return;
  }

  for (const task of sortedActive) {
    activeList.append(renderActiveTask(task));
  }
}

function emptyState(text: string): HTMLElement {
  const element = document.createElement("p");
  element.className = "empty-state";
  element.textContent = text;
  return element;
}

function renderActiveTask(task: Task): HTMLElement {
  const display = getDisplayState(task);
  const item = document.createElement("article");
  item.className = `task-row battery-${display.tone}`;
  item.style.setProperty("--battery-scale", String(display.percent / 100));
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

  const title = document.createElement("span");
  title.className = "task-title";
  title.textContent = task.title;

  const date = document.createElement("span");
  date.className = "task-date";
  date.textContent = formatDateShort(task.deadline);

  const days = formatDaysText(task.deadline);
  const countdown = document.createElement("span");
  countdown.className = "task-days";
  countdown.append(days.prefix, emphasis(days.number), days.suffix, priorityBadge(task.priority));

  content.append(title, date, countdown);
  item.append(content, checkbox);
  return item;
}

function emphasis(text: string): HTMLElement {
  const element = document.createElement("span");
  element.className = "days-number";
  element.textContent = text;
  return element;
}

function priorityBadge(priority: Priority): HTMLElement {
  const element = document.createElement("span");
  element.className = "priority-label";
  element.textContent = priorityMeta[priority].label;
  return element;
}

function renderCalendar(): void {
  const year = calendarBase.getFullYear();
  const month = calendarBase.getMonth();
  calendarTitle.textContent = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
  }).format(calendarBase);
  calendarGrid.innerHTML = "";

  const firstDay = new Date(year, month, 1);
  const offset = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const highestPriorityByDate = new Map<string, Priority>();

  for (const task of store.active) {
    const current = highestPriorityByDate.get(task.deadline);
    if (!current || priorityMeta[task.priority].rank < priorityMeta[current].rank) {
      highestPriorityByDate.set(task.deadline, task.priority);
    }
  }

  for (let i = 0; i < offset; i += 1) {
    calendarGrid.append(blankDay());
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, month, day);
    const key = toDateInputValue(date);
    const priority = highestPriorityByDate.get(key);
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "day-cell";
    cell.addEventListener("click", () => selectCalendarDate(key));

    const label = document.createElement("span");
    label.textContent = String(day);
    cell.append(label);

    if (key === todayString()) {
      cell.classList.add("today");
    }
    if (key === selectedCalendarDate) {
      cell.classList.add("selected");
    }
    if (priority) {
      cell.classList.add("has-task", `priority-${priority}`);
      cell.setAttribute("aria-label", `${key}，${priorityMeta[priority].label}`);
      const mark = document.createElement("small");
      mark.textContent = priorityMeta[priority].shortLabel;
      cell.append(mark);
    }

    calendarGrid.append(cell);
  }
}

function blankDay(): HTMLElement {
  const element = document.createElement("div");
  element.className = "day-cell blank";
  return element;
}

function selectCalendarDate(date: string): void {
  selectedCalendarDate = date;
  renderCalendar();
  renderSelectedDate();
}

function renderSelectedDate(): void {
  selectedDateTitle.textContent = new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(parseDate(selectedCalendarDate));
  selectedDateList.innerHTML = "";

  const tasks = sortActive(store.active.filter((task) => task.deadline === selectedCalendarDate));
  if (tasks.length === 0) {
    selectedDateList.append(emptyState("这天没有待办"));
    return;
  }

  for (const task of tasks) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `selected-task priority-${task.priority}`;
    item.addEventListener("click", () => openEditDialog(task.id));

    const title = document.createElement("span");
    title.textContent = task.title;

    const priority = document.createElement("small");
    priority.textContent = priorityMeta[task.priority].label;

    item.append(title, priority);
    selectedDateList.append(item);
  }
}

function toggleCalendar(): void {
  calendarView.hidden = !calendarView.hidden;
  if (!calendarView.hidden) {
    selectedCalendarDate = todayString();
    calendarBase = parseDate(selectedCalendarDate);
    renderCalendar();
    renderSelectedDate();
  }
}

function openSettingsDialog(): void {
  applySettings();
  if (!settingsDialog.open) {
    settingsDialog.showModal();
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();

  const title = titleInput.value.trim();
  const deadline = deadlineInput.value;
  const priority = priorityInput.value as Priority;

  if (!title || !deadline) {
    setStatus("请填写任务名和日期", true);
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
    task.note = "";
    task.updatedAt = now;
    void saveStoreAndRender("已更新");
  } else {
    store.active.push({
      id: createId(),
      title,
      deadline,
      priority,
      note: "",
      done: false,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    });
    void saveStoreAndRender("已添加");
  }

  closeDialog();
});

addButton.addEventListener("click", openCreateDialog);
calendarButton.addEventListener("click", toggleCalendar);
dragZone.addEventListener("pointerdown", (event) => {
  if (event.button === 0) {
    void invoke("start_window_drag");
  }
});
closeCalendarButton.addEventListener("click", () => {
  calendarView.hidden = true;
});
closeDialogButton.addEventListener("click", closeDialog);
dialog.addEventListener("close", resetForm);
closeSettingsButton.addEventListener("click", () => settingsDialog.close());
hideWindowButton.addEventListener("click", () => void invoke("minimize_window"));
maximizeWindowButton.addEventListener("click", () => void invoke("toggle_maximize"));
closeWindowButton.addEventListener("click", () => void invoke("hide_window"));
resetWindowButton.addEventListener("click", () => {
  void invoke("reset_window_position").catch((error) => setStatus(String(error), true));
});

deleteEditButton.addEventListener("click", () => {
  if (editingId) {
    void deleteActiveTask(editingId);
  }
  closeDialog();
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
  applySettings();
});

fontSizeInput.addEventListener("change", () => {
  void persistSettings().catch((error) => setStatus(String(error), true));
});

async function completeTask(id: string, row: HTMLElement): Promise<void> {
  row.classList.add("task-completing");
  await wait(420);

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
  await saveStoreAndRender("已完成");
}

async function deleteActiveTask(id: string): Promise<void> {
  store.active = store.active.filter((task) => task.id !== id);
  await saveStoreAndRender("已删除");
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") {
    return;
  }

  if (dialog.open) {
    closeDialog();
  } else if (settingsDialog.open) {
    settingsDialog.close();
  } else if (!calendarView.hidden) {
    calendarView.hidden = true;
  }
});

resetForm();
void loadData();
void listen("open-settings", openSettingsDialog);
