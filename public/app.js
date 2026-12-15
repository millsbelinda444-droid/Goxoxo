const $ = (selector) => document.querySelector(selector);
const roomListEl = $("#room-list");
const messagesList = $("#messages-list");
const messageInput = $("#message-input");
const messageForm = $("#message-form");
const authModal = $("#auth-modal");
const roomModal = $("#room-modal");

let currentUser = null;
let currentRoom = null;
let rooms = [];
let lastCursor = 0;
let eventStream = null;
let authMode = "guest";
const seenMessages = new Set();

const escapeHTML = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers },
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Something went wrong. Please try again.");
  return result;
}

function setAuthMode(mode) {
  authMode = mode;
  document.querySelectorAll(".auth-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.mode === mode));
  const accountMode = mode !== "guest";
  $("#email-field").hidden = !accountMode;
  $("#password-field").hidden = !accountMode;
  $("#auth-name").hidden = mode === "login";
  $("#name-label").hidden = mode === "login";
  $("#auth-email").required = accountMode;
  $("#auth-password").required = accountMode;
  $("#auth-name").required = mode !== "login";
  $("#auth-password").autocomplete = mode === "register" ? "new-password" : "current-password";
  $("#auth-title").innerHTML = mode === "guest" ? "Good chats start<br>with a hello." : mode === "register" ? "Make this place<br>your own." : "Welcome<br>back.";
  $("#auth-submit").innerHTML = `${mode === "guest" ? "Join the conversation" : mode === "register" ? "Create your account" : "Sign in"} <span>→</span>`;
  $("#create-account-toggle").textContent = mode === "register" ? "Sign in instead" : "Create an account instead";
  $("#auth-error").textContent = "";
}

document.querySelectorAll(".auth-tab").forEach((tab) => tab.addEventListener("click", () => setAuthMode(tab.dataset.mode)));
$("#create-account-toggle").addEventListener("click", () => setAuthMode(authMode === "register" ? "login" : "register"));

$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorEl = $("#auth-error");
  errorEl.textContent = "";
  const payload = authMode === "guest"
    ? { name: $("#auth-name").value }
    : { email: $("#auth-email").value, password: $("#auth-password").value, ...(authMode === "register" ? { name: $("#auth-name").value } : {}) };
  try {
    const result = await api(`/api/auth/${authMode}`, { method: "POST", body: JSON.stringify(payload) });
    await startApp(result.user);
  } catch (error) {
    errorEl.textContent = error.message;
  }
});

async function startApp(user) {
  currentUser = user;
  authModal.classList.add("modal-hidden");
  $("#profile-name").textContent = user.name;
  $("#profile-email").textContent = user.email || "Guest · online";
  $("#profile-avatar").textContent = user.name.slice(0, 1).toUpperCase();
  $("#profile-avatar").style.background = user.color;
  await loadRooms();
  connectEvents();
}

async function checkSession() {
  try {
    const { user } = await api("/api/session");
    if (user) await startApp(user);
    else authModal.classList.remove("modal-hidden");
  } catch {
    authModal.classList.remove("modal-hidden");
    $("#auth-error").textContent = "Could not connect to Bako. Refresh to try again.";
  }
}

async function loadRooms() {
  const { rooms: loadedRooms } = await api("/api/rooms");
  rooms = loadedRooms;
  renderRooms($("#room-search").value);
  if (!currentRoom || !rooms.some((room) => room.id === currentRoom.id)) {
    if (rooms[0]) await openRoom(rooms[0].id);
  } else {
    currentRoom = rooms.find((room) => room.id === currentRoom.id);
    renderRoomHeader();
  }
}

function renderRooms(filter = "") {
  const normalized = filter.trim().toLowerCase();
  const visible = rooms.filter((room) => room.name.toLowerCase().includes(normalized) || room.description.toLowerCase().includes(normalized));
  roomListEl.innerHTML = visible.length ? visible.map((room) => `
    <button class="room-link ${room.id === currentRoom?.id ? "active" : ""}" data-room-id="${escapeHTML(room.id)}" title="${escapeHTML(room.description)}">
      <span class="room-hash">#</span><span class="room-link-label">${escapeHTML(room.name)}</span>${room.messageCount ? `<span class="room-badge">${room.messageCount > 99 ? "99+" : room.messageCount}</span>` : ""}
    </button>`).join("") : `<p class="no-rooms">No rooms found. Try another search.</p>`;
  roomListEl.querySelectorAll("[data-room-id]").forEach((button) => button.addEventListener("click", () => {
    openRoom(button.dataset.roomId);
    $(".sidebar").classList.remove("open");
  }));
}

function renderRoomHeader() {
  if (!currentRoom) return;
  $("#room-title").textContent = currentRoom.name;
  $("#room-description").textContent = currentRoom.description || "A place for good conversations";
  messageInput.placeholder = `Message #${currentRoom.name}`;
  renderRooms($("#room-search").value);
}

async function openRoom(roomId) {
  const room = rooms.find((item) => item.id === roomId);
  if (!room) return;
  currentRoom = room;
  lastCursor = 0;
  seenMessages.clear();
  messagesList.innerHTML = "";
  renderRoomHeader();
  const start = document.createElement("section");
  start.className = "room-start";
  start.innerHTML = `<span class="hash-mark">#</span><h2>Welcome to #${escapeHTML(room.name)}</h2><p>${escapeHTML(room.description || "A place for good conversations")} · This is the beginning of something good.</p>`;
  messagesList.append(start);
  try {
    const { messages } = await api(`/api/rooms/${encodeURIComponent(room.id)}/messages`);
    messages.forEach(renderMessage);
    scrollToBottom();
  } catch (error) {
    showToast(error.message);
  }
}

function timeLabel(value) {
  const time = new Date(`${value.replace(" ", "T")}Z`);
  if (Number.isNaN(time.getTime())) return "";
  return time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function renderMessage(message) {
  if (seenMessages.has(message.id)) return;
  seenMessages.add(message.id);
  lastCursor = Math.max(lastCursor, message.cursor || 0);
  if (message.roomId !== currentRoom?.id) return;
  const own = message.userId === currentUser?.id;
  const node = document.createElement("article");
  node.className = `message ${own ? "own-message" : ""}`;
  const palette = ["#f3c1a8", "#d9c1ff", "#b4d8c6", "#f1c1d0", "#bfd0f4"];
  const color = currentUser && own ? currentUser.color : palette[(message.senderName.charCodeAt(0) || 0) % palette.length];
  node.innerHTML = `<span class="avatar" style="background:${escapeHTML(color)}">${escapeHTML(message.senderName.slice(0, 1).toUpperCase())}</span><div class="message-main"><div class="message-meta"><span class="message-name">${escapeHTML(message.senderName)}${own ? " <span style='color:#a1a794;font-weight:500'>you</span>" : ""}</span><time class="message-time">${escapeHTML(timeLabel(message.createdAt))}</time></div><p class="message-body">${escapeHTML(message.body)}</p></div>`;
  messagesList.append(node);
  scrollToBottom();
}

function scrollToBottom() {
  const area = $("#messages-area");
  requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });
}

function connectEvents() {
  eventStream?.close();
  eventStream = new EventSource("/api/events");
  eventStream.addEventListener("message", (event) => {
    const { message } = JSON.parse(event.data);
    renderMessage(message);
    rooms = rooms.map((room) => room.id === message.roomId ? { ...room, lastMessage: message.body, messageCount: room.messageCount + 1 } : room);
    renderRooms($("#room-search").value);
  });
  eventStream.addEventListener("rooms", (event) => {
    const { rooms: nextRooms } = JSON.parse(event.data);
    rooms = nextRooms;
    renderRooms($("#room-search").value);
  });
  eventStream.addEventListener("presence", (event) => {
    $("#online-count").textContent = JSON.parse(event.data).count;
  });
  eventStream.onerror = () => {
    if (eventStream.readyState === EventSource.CLOSED) showToast("Live connection closed. Refresh to reconnect.");
  };
}

messageInput.addEventListener("input", () => {
  $("#send-button").disabled = !messageInput.value.trim();
  messageInput.style.height = "auto";
  messageInput.style.height = `${Math.min(messageInput.scrollHeight, 110)}px`;
});
messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    if (messageInput.value.trim()) messageForm.requestSubmit();
  }
});
messageForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = messageInput.value.trim();
  if (!body || !currentRoom) return;
  messageInput.value = "";
  messageInput.dispatchEvent(new Event("input"));
  try {
    const { message } = await api(`/api/rooms/${encodeURIComponent(currentRoom.id)}/messages`, { method: "POST", body: JSON.stringify({ body }) });
    renderMessage(message);
  } catch (error) {
    messageInput.value = body;
    messageInput.dispatchEvent(new Event("input"));
    showToast(error.message);
  }
  messageInput.focus();
});

$("#room-search").addEventListener("input", (event) => renderRooms(event.target.value));
$("#focus-search").addEventListener("click", () => $("#room-search").focus());
$("#new-room-open").addEventListener("click", () => {
  $("#room-error").textContent = "";
  roomModal.classList.remove("modal-hidden");
  $("#room-name").focus();
});
$("#new-room-close").addEventListener("click", () => roomModal.classList.add("modal-hidden"));
roomModal.addEventListener("click", (event) => { if (event.target === roomModal) roomModal.classList.add("modal-hidden"); });
$("#room-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#room-error").textContent = "";
  try {
    const { room } = await api("/api/rooms", { method: "POST", body: JSON.stringify({ name: $("#room-name").value, description: $("#room-description-input").value }) });
    $("#room-form").reset();
    roomModal.classList.add("modal-hidden");
    await loadRooms();
    await openRoom(room.id);
  } catch (error) {
    $("#room-error").textContent = error.message;
  }
});
$("#logout-button").addEventListener("click", async () => {
  await api("/api/auth/logout", { method: "POST", body: "{}" });
  eventStream?.close();
  currentUser = null;
  authModal.classList.remove("modal-hidden");
  setAuthMode("guest");
});
$("#dismiss-welcome").addEventListener("click", () => $("#welcome-banner").classList.add("dismissed"));
$("#composer-emoji").addEventListener("click", () => {
  messageInput.value += "☺";
  messageInput.dispatchEvent(new Event("input"));
  messageInput.focus();
});
$("#mobile-menu").addEventListener("click", () => $(".sidebar").classList.add("open"));
$("#mobile-close").addEventListener("click", () => $(".sidebar").classList.remove("open"));
$("#profile-button").addEventListener("click", () => $("#logout-button").click());

let toastTimer;
function showToast(message) {
  let toast = $("#toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "toast";
    toast.className = "toast";
    document.body.append(toast);
  }
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3200);
}

checkSession();
