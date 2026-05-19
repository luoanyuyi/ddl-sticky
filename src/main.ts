import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "./styles.css";

type Priority = "low" | "medium" | "high" | "urgent";
type BatteryTone = "calm" | "watch" | "urgent";
type LayoutMode = "task" | "calendar";

type UrgencyState = {
  score: number;
  tone: BatteryTone;
  batteryPercent: number;
};

type Task = {
  id: string;
  title: string;
  deadline: string;
  priority: Priority;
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

const priorityMeta: Record<Priority, { rank: number }> = {
  urgent: { rank: 0 },
  high: { rank: 1 },
  medium: { rank: 2 },
  low: { rank: 3 },
};

const PRIORITY_SCORE: Record<Priority, number> = {
  urgent: 100,
  high: 68,
  medium: 34,
  low: 0,
};

const PRIORITY_PENALTY: Record<Priority, number> = {
  urgent: 70,
  high: 40,
  medium: 14,
  low: 0,
};

let store: Store = { active: [], history: [] };
let settings: AppSettings = { fontSize: 14, autoStart: false };
let editingId: string | null = null;
let calendarBase = new Date();
let selectedCalendarDate: string | null = null;
let dailyRefreshTimer: number | null = null;
let layoutLocked = true;
let scrollHideTimer: number | null = null;
let scrollFramePending = false;
let currentLayoutMode: LayoutMode = "task";
const urgencyCache = new Map<string, UrgencyState>();

const addButton = mustQuery<HTMLButtonElement>("#add-button");
const calendarButton = mustQuery<HTMLButtonElement>("#calendar-button");
const lockLayoutButton = mustQuery<HTMLButtonElement>("#lock-layout-button");
const dragZone = mustQuery<HTMLElement>("#drag-zone");
const hideWindowButton = mustQuery<HTMLButtonElement>("#hide-window-button");
const maximizeWindowButton = mustQuery<HTMLButtonElement>("#maximize-window-button");
const closeWindowButton = mustQuery<HTMLButtonElement>("#close-window-button");
const dialog = mustQuery<HTMLDialogElement>("#task-dialog");
const dialogTitle = mustQuery<HTMLElement>("#dialog-title");
const cancelDialogButton = mustQuery<HTMLButtonElement>("#cancel-dialog-button");
const titleInput = mustQuery<HTMLInputElement>("#title-input");
const deadlineInput = mustQuery<HTMLInputElement>("#deadline-input");
const priorityInput = mustQuery<HTMLSelectElement>("#priority-input");
const form = mustQuery<HTMLFormElement>("#task-form");
const deleteEditButton = mustQuery<HTMLButtonElement>("#delete-edit-button");
const tasksView = mustQuery<HTMLElement>("#tasks-view");
const taskScrollbar = mustQuery<HTMLElement>("#task-scrollbar");
const taskScrollbarThumb = mustQuery<HTMLElement>("#task-scrollbar-thumb");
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
  return crypto.randomUUID();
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

function computeUrgency(task: Task): UrgencyState {
  const daysLeft = getDayDiff(task.deadline);
  const timeScore =
    daysLeft < 0 ? 100 :
    daysLeft === 0 ? 96 :
    daysLeft <= 1 ? 88 :
    daysLeft <= 3 ? 74 :
    daysLeft <= 7 ? 56 :
    daysLeft <= 14 ? 34 :
    daysLeft <= 30 ? 18 :
    6;
  const created = task.createdAt ? new Date(task.createdAt) : new Date();
  const createdDay = new Date(created.getFullYear(), created.getMonth(), created.getDate());
  const deadline = parseDate(task.deadline);
  const total = Math.max(1, deadline.getTime() - createdDay.getTime());
  const remaining = deadline.getTime() - startOfToday().getTime();
  const timePercent = Math.max(0, Math.min(100, Math.round((remaining / total) * 100)));
  const score = Math.round(timeScore * 0.62 + PRIORITY_SCORE[task.priority] * 0.38);
  const batteryPercent = Math.max(0, Math.min(100, Math.round(timePercent - PRIORITY_PENALTY[task.priority] * 0.55)));
  const tone = score >= 70 || daysLeft < 0 ? "urgent" : score >= 40 ? "watch" : "calm";

  return { score, tone, batteryPercent };
}

function getUrgencyState(task: Task): UrgencyState {
  let cached = urgencyCache.get(task.id);
  if (!cached) {
    cached = computeUrgency(task);
    urgencyCache.set(task.id, cached);
  }
  return cached;
}

function sortActive(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    const scoreDiff = getUrgencyState(b).score - getUrgencyState(a).score;
    if (scoreDiff !== 0) {
      return scoreDiff;
    }
    const deadlineDiff = a.deadline.localeCompare(b.deadline);
    if (deadlineDiff !== 0) {
      return deadlineDiff;
    }
    const priorityDiff = priorityMeta[a.priority].rank - priorityMeta[b.priority].rank;
    if (priorityDiff !== 0) {
      return priorityDiff;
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
  scheduleDailyRefresh();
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
    if (message) {
      setStatus(message);
    }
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
  } else {
    resetForm();
  }
}

function renderAll(): void {
  urgencyCache.clear();
  renderTasks();
  if (!calendarView.hidden) {
    renderCalendar();
    renderSelectedDate();
  }
}

function renderTasks(): void {
  const sortedActive = sortActive(store.active);
  activeList.innerHTML = "";

  if (sortedActive.length === 0) {
    activeList.append(emptyState("没有待办"));
    updateTaskOverflowState();
    return;
  }

  for (const task of sortedActive) {
    activeList.append(renderActiveTask(task));
  }
  updateTaskOverflowState();
}

function emptyState(text: string): HTMLElement {
  const element = document.createElement("p");
  element.className = "empty-state";
  element.textContent = text;
  return element;
}

function renderActiveTask(task: Task): HTMLElement {
  const urgency = getUrgencyState(task);
  const item = document.createElement("article");
  item.className = `task-row battery-${urgency.tone}`;
  item.style.setProperty("--battery-scale", String(urgency.batteryPercent / 100));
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
  countdown.append(days.prefix, emphasis(days.number), days.suffix);

  const meta = document.createElement("span");
  meta.className = "task-meta";
  meta.append(date, countdown);

  content.append(title, meta);
  item.append(content, checkbox);
  return item;
}

function emphasis(text: string): HTMLElement {
  const element = document.createElement("span");
  element.className = "days-number";
  element.textContent = text;
  return element;
}

function renderCalendar(): void {
  const year = calendarBase.getFullYear();
  const month = calendarBase.getMonth();
  const today = todayString();
  calendarTitle.textContent = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
  }).format(calendarBase);
  calendarGrid.innerHTML = "";

  const firstDay = new Date(year, month, 1);
  const offset = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const calendarToneByDate = getCalendarToneByDate();

  const fragment = document.createDocumentFragment();
  for (let i = 0; i < offset; i += 1) {
    fragment.append(blankDay());
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, month, day);
    const key = toDateInputValue(date);
    const tone = calendarToneByDate.get(key);
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "day-cell";
    cell.dataset.key = key;
    cell.addEventListener("click", () => selectCalendarDate(key));

    const label = document.createElement("span");
    label.textContent = String(day);
    cell.append(label);

    if (key === today) {
      cell.classList.add("today");
    }
    if (key === selectedCalendarDate) {
      cell.classList.add("selected");
    }
    if (tone) {
      cell.classList.add("has-task", `tone-${tone}`);
      cell.setAttribute("aria-label", `${key}，有待办`);
    }

    fragment.append(cell);
  }

  calendarGrid.append(fragment);
}

function blankDay(): HTMLElement {
  const element = document.createElement("div");
  element.className = "day-cell blank";
  return element;
}

function selectCalendarDate(date: string): void {
  if (selectedCalendarDate === date) {
    return;
  }
  const previous = selectedCalendarDate;
  selectedCalendarDate = date;
  if (previous) {
    calendarGrid.querySelector(`[data-key="${previous}"]`)?.classList.remove("selected");
  }
  calendarGrid.querySelector(`[data-key="${date}"]`)?.classList.add("selected");
  renderSelectedDate();
}

function renderSelectedDate(): void {
  if (!selectedCalendarDate) {
    selectedDateTitle.textContent = "选择日期查看待办";
    selectedDateList.innerHTML = "";
    return;
  }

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
    item.className = "selected-task";
    item.addEventListener("click", () => openEditDialog(task.id));

    const title = document.createElement("span");
    title.textContent = task.title;

    item.append(title);
    selectedDateList.append(item);
  }
}

async function openCalendar(): Promise<void> {
  if (!calendarView.hidden) {
    return;
  }
  await switchWindowLayout("calendar");
  selectedCalendarDate = null;
  calendarBase = new Date();
  calendarView.hidden = false;
  renderCalendar();
  renderSelectedDate();
}

async function closeCalendar(): Promise<void> {
  if (calendarView.hidden) {
    return;
  }
  calendarView.hidden = true;
  await switchWindowLayout("task");
  updateTaskOverflowState();
}

async function toggleCalendar(): Promise<void> {
  if (calendarView.hidden) {
    await openCalendar();
  } else {
    await closeCalendar();
  }
}

async function switchWindowLayout(nextMode: LayoutMode): Promise<void> {
  if (currentLayoutMode === nextMode) {
    return;
  }
  if (layoutLocked) {
    currentLayoutMode = nextMode;
    await invoke("set_window_layout_mode", { mode: nextMode }).catch((error) =>
      setStatus(String(error), true),
    );
    return;
  }
  try {
    await invoke("switch_window_layout", {
      fromMode: currentLayoutMode,
      toMode: nextMode,
    });
    currentLayoutMode = nextMode;
  } catch (error) {
    setStatus(String(error), true);
  }
}

function openSettingsDialog(): void {
  applySettings();
  if (!settingsDialog.open) {
    settingsDialog.showModal();
  }
}

function bindMainEvents(): void {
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
      task.updatedAt = now;
      void saveStoreAndRender("已更新");
    } else {
      store.active.push({
        id: createId(),
        title,
        deadline,
        priority,
        done: false,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      });
      void saveStoreAndRender("已添加");
    }

    closeDialog();
  });

  addButton.addEventListener("click", () => openCreateDialog());
  calendarButton.addEventListener("click", () => void toggleCalendar());
  lockLayoutButton.addEventListener("click", () => void toggleLayoutLock());
  dragZone.addEventListener("pointerdown", (event) => {
    if (event.button === 0 && !layoutLocked) {
      void invoke("start_window_drag");
    }
  });
  closeCalendarButton.addEventListener("click", () => void closeCalendar());
  cancelDialogButton.addEventListener("click", closeDialog);
  dialog.addEventListener("close", resetForm);
  closeSettingsButton.addEventListener("click", () => settingsDialog.close());
  hideWindowButton.addEventListener("click", () => void invoke("minimize_window"));
  maximizeWindowButton.addEventListener("click", () => void invoke("toggle_maximize"));
  closeWindowButton.addEventListener("click", () => void invoke("hide_window"));

  deleteEditButton.addEventListener("click", () => {
    if (editingId) {
      void deleteActiveTask(editingId);
    }
    closeDialog();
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

  void listen("open-settings", () => openSettingsDialog());
  prevMonthButton.addEventListener("click", () => {
    calendarBase = new Date(calendarBase.getFullYear(), calendarBase.getMonth() - 1, 1);
    selectedCalendarDate = null;
    renderCalendar();
    renderSelectedDate();
  });

  nextMonthButton.addEventListener("click", () => {
    calendarBase = new Date(calendarBase.getFullYear(), calendarBase.getMonth() + 1, 1);
    selectedCalendarDate = null;
    renderCalendar();
    renderSelectedDate();
  });
}

function getCalendarToneByDate(): Map<string, BatteryTone> {
  const scoreByDate = new Map<string, number>();
  const toneByDate = new Map<string, BatteryTone>();
  for (const task of store.active) {
    if (!isValidDateInput(task.deadline)) {
      continue;
    }
    const urgency = getUrgencyState(task);
    const currentScore = scoreByDate.get(task.deadline);
    if (currentScore === undefined || urgency.score > currentScore) {
      scoreByDate.set(task.deadline, urgency.score);
      toneByDate.set(task.deadline, urgency.tone);
    }
  }
  return toneByDate;
}

function isValidDateInput(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && toDateInputValue(parseDate(value)) === value;
}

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
  await saveStoreAndRender("");
}

async function deleteActiveTask(id: string): Promise<void> {
  store.active = store.active.filter((task) => task.id !== id);
  await saveStoreAndRender("已删除");
}

function scheduleDailyRefresh(): void {
  if (dailyRefreshTimer !== null) {
    window.clearTimeout(dailyRefreshTimer);
  }

  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2);
  dailyRefreshTimer = window.setTimeout(() => {
    renderAll();
    scheduleDailyRefresh();
  }, tomorrow.getTime() - now.getTime());
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function bindKeyboardEvents(): void {
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") {
      return;
    }
    if (!dialog.open && !settingsDialog.open && !calendarView.hidden) {
      void closeCalendar();
    }
  });
}

function bindResizeEvents(): void {
  let pending = false;
  window.addEventListener("resize", () => {
    if (pending) {
      return;
    }
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      updateTaskOverflowState();
    });
  });
}

function bindTaskScrollEvents(): void {
  tasksView.addEventListener(
    "scroll",
    () => {
      if (!scrollFramePending) {
        scrollFramePending = true;
        requestAnimationFrame(() => {
          scrollFramePending = false;
          updateTaskOverflowState();
        });
      }
      taskScrollbar.classList.add("is-visible");
      if (scrollHideTimer !== null) {
        window.clearTimeout(scrollHideTimer);
      }
      scrollHideTimer = window.setTimeout(() => {
        taskScrollbar.classList.remove("is-visible");
        scrollHideTimer = null;
      }, 700);
    },
    { passive: true },
  );
}

async function toggleLayoutLock(): Promise<void> {
  const nextLocked = !layoutLocked;
  try {
    await invoke("set_layout_locked", { locked: nextLocked });
    setLayoutLocked(nextLocked);
  } catch (error) {
    setStatus(String(error), true);
  }
}

function setLayoutLocked(locked: boolean): void {
  layoutLocked = locked;
  lockLayoutButton.classList.toggle("is-locked", locked);
  lockLayoutButton.setAttribute("aria-pressed", String(locked));
  lockLayoutButton.setAttribute("aria-label", locked ? "解锁窗口位置和大小" : "锁定窗口位置和大小");
  maximizeWindowButton.hidden = locked;
}

function updateTaskOverflowState(): void {
  const scrollHeight = activeList.scrollHeight;
  const clientHeight = tasksView.clientHeight;
  const hasOverflow = scrollHeight > clientHeight + 1;
  tasksView.classList.toggle("has-overflow", hasOverflow);
  taskScrollbar.hidden = !hasOverflow;
  if (!hasOverflow) {
    taskScrollbar.classList.remove("is-visible");
    taskScrollbarThumb.style.height = "";
    taskScrollbarThumb.style.transform = "";
    return;
  }

  const trackHeight = taskScrollbar.clientHeight;
  const thumbHeight = Math.max(18, Math.round((clientHeight / scrollHeight) * trackHeight));
  const maxTop = Math.max(0, trackHeight - thumbHeight);
  const maxScroll = Math.max(1, scrollHeight - clientHeight);
  const top = Math.round((tasksView.scrollTop / maxScroll) * maxTop);
  taskScrollbarThumb.style.height = `${thumbHeight}px`;
  taskScrollbarThumb.style.transform = `translateY(${top}px)`;
}

resetForm();
bindMainEvents();
bindKeyboardEvents();
bindResizeEvents();
bindTaskScrollEvents();
setLayoutLocked(layoutLocked);
void invoke("set_layout_locked", { locked: layoutLocked }).catch((error) =>
  setStatus(String(error), true),
);
void loadData();
