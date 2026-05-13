(() => {
  "use strict";

  window.addEventListener("error", (event) => {
    const error = document.querySelector("#appError");
    if (!error) return;
    error.hidden = false;
    error.textContent = `App load error: ${event.message}`;
  });

  window.addEventListener("unhandledrejection", (event) => {
    const error = document.querySelector("#appError");
    if (!error) return;
    error.hidden = false;
    error.textContent = `App load error: ${event.reason && event.reason.message ? event.reason.message : "Unknown error"}`;
  });

  const STORAGE_KEY = "eventura-prototype-v1";
  const LEGACY_STORAGE_KEY = "velvet-pass-prototype-v2";
  const SESSION_KEY = "eventura-session-token";

  const starterEvents = [
    {
      id: "event-rooftop",
      name: "Midnight Rooftop",
      visibility: "public",
      invited: true,
      dj: "DJ Luna",
      price: 500,
      location: "Rooftop 404, Managua",
      time: "2026-05-02T22:30",
      drinks: "Flor de Cana, mojitos, tonic bar",
      description: "A clean black-and-gold rooftop night with reggaeton, afro house, and a strict dress-to-impress vibe.",
      image: "https://images.unsplash.com/photo-1566737236500-c8ac43014a67?auto=format&fit=crop&w=1200&q=80"
    },
    {
      id: "event-vault",
      name: "The Vault",
      visibility: "private",
      invited: true,
      dj: "Nico Waves",
      price: 500,
      location: "Hidden Lounge, Managua",
      time: "2026-05-10T23:00",
      drinks: "Champagne, tequila, zero-proof cocktails",
      description: "Invite-only basement party with VIP tables, deep lights, and a smaller crowd.",
      image: "https://images.unsplash.com/photo-1533174072545-7a4b6ad7a6c3?auto=format&fit=crop&w=1200&q=80"
    },
    {
      id: "event-pool",
      name: "After Hours Pool",
      visibility: "public",
      invited: true,
      dj: "Mara Beat",
      price: 500,
      location: "Casa Azul, Granada",
      time: "2026-05-17T20:00",
      drinks: "Beer buckets, spritz, fresh juice mixers",
      description: "Warm poolside party with Latin house, swimwear-friendly styling, and late-night food.",
      image: "https://images.unsplash.com/photo-1505236858219-8359eb29e329?auto=format&fit=crop&w=1200&q=80"
    }
  ];

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  let activeFilter = "all";
  let creatingAccount = false;
  let scanStream = null;
  let scanFrame = 0;
  let nativeDetector = null;
  let activeScanEventId = null;
  let activeExitRequestCode = null;
  let uploadedEventImage = "";
  let hostTicketSearch = "";
  let hostStatusFilter = "all";
  let activeHostTab = "overview";
  let state = makeFallbackState();

  function makeId(prefix) {
    return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function makeTicketCode(eventId) {
    const suffix = String(eventId || "party").slice(-4).toUpperCase().replace(/[^A-Z0-9]/g, "X");
    const bytes = new Uint8Array(6);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      bytes.forEach((_, index) => {
        bytes[index] = Math.floor(Math.random() * 256);
      });
    }
    const randomPart = Array.from(bytes)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    return `EV-${suffix}-${randomPart}`;
  }

  function makeFallbackState() {
    return {
      activeUserId: "user-elena",
      users: [
        { id: "user-elena", name: "Elena Ramirez", username: "elena.vip", contact: "elena@gmail.com", provider: "google", attended: 0 },
        { id: "user-mateo", name: "Mateo Cruz", username: "mateo.cruz", contact: "mateo@gmail.com", provider: "google", attended: 0 }
      ],
      events: starterEvents,
      tickets: [],
      scanLogs: [],
      announcements: [],
      staffIds: [],
      inviteLists: [
        { id: "list-vip", name: "VIP Friends", memberIds: ["user-elena", "user-mateo"], createdAt: Date.now() }
      ]
    };
  }

  function normalizeState(nextState) {
    const fallback = makeFallbackState();
    const normalized = { ...fallback, ...nextState };
    normalized.users = (normalized.users || []).map((user) => ({
      ...user,
      username: user.username || makeUsername(user.name || user.contact || "guest"),
      contact: String(user.contact || user.email || "").trim().toLowerCase(),
      provider: user.provider || "google",
      attended: Number(user.attended || 0)
    }));
    normalized.events = normalized.events || [];
    normalized.tickets = normalized.tickets || [];
    normalized.scanLogs = normalized.scanLogs || [];
    normalized.announcements = normalized.announcements || [];
    normalized.staffIds = normalized.staffIds || [];
    normalized.inviteLists = normalized.inviteLists || [];
    normalized.events = normalized.events.map((event) => ({
      ...event,
      capacity: Number(event.capacity || 150),
      inviteCode: event.inviteCode || makeInviteCode(event.name || event.id)
    }));
    return normalized;
  }

  function loadLocalState() {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY));
      return stored ? normalizeState(stored) : makeFallbackState();
    } catch {
      return makeFallbackState();
    }
  }

  async function loadSharedState() {
    const localState = loadLocalState();
    const localUser = localState.users.find((user) => user.id === localState.activeUserId);
    const localEmail = String(localUser?.contact || "").trim().toLowerCase();
    state = localState;
    try {
      const response = await fetch("/api/state", { cache: "no-store" });
      const shared = await response.json();
      if (shared) {
        const sharedState = normalizeState(shared);
        const matchingUser = sharedState.users.find((user) => String(user.contact || "").toLowerCase() === localEmail);
        state = normalizeState({ ...sharedState, activeUserId: matchingUser ? matchingUser.id : localState.activeUserId });
      }
    } catch {
      // Stay quiet in local-only mode; the app can still run from local state.
    }
    saveLocalState();
  }

  function saveLocalState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function saveState() {
    saveLocalState();
    return syncStateToServer().catch(() => {});
  }

  function syncStateToServer() {
    const sharedState = {
      users: state.users,
      events: state.events,
      tickets: state.tickets,
      scanLogs: state.scanLogs,
      announcements: state.announcements,
      staffIds: state.staffIds,
      inviteLists: state.inviteLists
    };
    return fetch("/api/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sharedState)
    }).then(async (response) => {
      const payload = await response.json().catch(() => null);
      if (response.ok && payload && payload.state) {
        state = normalizeState({ ...payload.state, activeUserId: state.activeUserId });
        saveLocalState();
      }
      return response;
    });
  }

  function activeUser() {
    return state.users.find((user) => user.id === state.activeUserId) || state.users[0];
  }

  function activeUserEmail() {
    return String(activeUser().contact || "").trim().toLowerCase();
  }

  function makeUsername(value) {
    return String(value || "guest")
      .toLowerCase()
      .replace(/@.*/, "")
      .replace(/[^a-z0-9]+/g, ".")
      .replace(/^\.+|\.+$/g, "")
      .slice(0, 24) || `guest.${Math.random().toString(36).slice(2, 6)}`;
  }

  function makeInviteCode(value) {
    const clean = String(value || "event")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 18);
    return `${clean || "event"}-${Math.random().toString(36).slice(2, 7)}`;
  }

  async function restoreSession() {
    const token = localStorage.getItem(SESSION_KEY);
    if (!token) return false;
    try {
      const response = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token })
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) throw new Error(payload.error || "Session failed");
      state = normalizeState({ ...payload.state, activeUserId: payload.user.id });
      saveLocalState();
      return true;
    } catch {
      localStorage.removeItem(SESSION_KEY);
      return false;
    }
  }

  async function signInWithEmail({ name, contact, username, password }) {
    const email = String(contact || "").trim().toLowerCase();
    const cleanUsername = makeUsername(username || email || name);
    const response = await fetch("/api/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, username: cleanUsername, password })
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || !payload.ok) throw new Error((payload && payload.error) || "Sign-in failed");
    state = normalizeState({ ...payload.state, activeUserId: payload.user.id });
    localStorage.setItem(SESSION_KEY, payload.token);
    saveLocalState();
    return payload.user;
  }

  function toast(message) {
    const toastEl = $("#toast");
    toastEl.textContent = message;
    toastEl.hidden = false;
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, 2600);
  }

  function formatTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Time TBD";
    return date.toLocaleString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit"
    });
  }

  function money(value) {
    return `C$${Number(value || 0).toLocaleString()}`;
  }

  function createLocalTicket(event, user) {
    const discount = user.attended > 0 && user.attended % 6 === 0 ? 100 : 0;
    const usedCodes = new Set(state.tickets.map((item) => item.code));
    let code = makeTicketCode(event.id);
    while (usedCodes.has(code)) code = makeTicketCode(event.id);

    const ticket = {
      eventId: event.id,
      userId: user.id,
      code,
      name: user.name,
      contact: user.contact,
      price: Math.max(0, Number(event.price || 0) - discount),
      createdAt: Date.now(),
      checkedIn: false,
      issuedBy: "local-fallback"
    };

    state.tickets.push(ticket);
    user.attended = Number(user.attended || 0) + 1;
    saveState();
    return ticket;
  }

  function userTicketFor(eventId) {
    return state.tickets.find((ticket) => ticket.eventId === eventId && ticket.userId === activeUser().id);
  }

  function latestUserTicket() {
    return state.tickets
      .filter((ticket) => ticket.userId === activeUser().id)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  function userTickets() {
    return state.tickets
      .filter((ticket) => ticket.userId === activeUser().id)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  function visibleEvents() {
    const invitedByLink = new URLSearchParams(location.search).get("invite");
    return state.events.filter((event) => {
      const invitedUserIds = Array.isArray(event.invitedUserIds) ? event.invitedUserIds : [];
      const allowed =
        event.visibility === "public" ||
        invitedUserIds.includes(activeUser().id) ||
        event.inviteCode === invitedByLink ||
        event.invited;
      if (!allowed) return false;
      if (activeFilter === "all") return true;
      if (activeFilter === "public") return event.visibility === "public";
      return event.visibility === "private" && (invitedUserIds.includes(activeUser().id) || event.invited);
    });
  }

  function render() {
    renderAccount();
    renderEvents();
    renderTicket();
    renderRewards();
    renderHost();
    hydrateQrCodes();
    checkPendingExitPrompt();
  }

  function renderAccount() {
    const user = activeUser();
    $("#profileNameLabel").textContent = user.name;
    $("#accountSelect").innerHTML = [
      ...state.users.map((account) => `<option value="${account.id}">${account.name} (@${account.username || makeUsername(account.name)})</option>`),
      '<option value="new">+ Add new person</option>'
    ].join("");
    $("#accountSelect").value = user.id;
  }

  function renderEvents() {
    const grid = $("#eventGrid");
    grid.innerHTML = visibleEvents()
      .map((event) => {
        const ticket = userTicketFor(event.id);
        const sold = eventGuests(event.id).length;
        const soldOut = Number(event.capacity || 0) > 0 && sold >= Number(event.capacity || 0) && !ticket;
        return `
          <article class="event-card">
            <div class="event-image" style="--image: url('${event.image}')"></div>
            <div class="event-body">
              <div class="event-topline">
                <span>${event.visibility === "public" ? "Public nearby" : "Private invite"}</span>
                <strong>${soldOut ? "Sold out" : money(event.price)}</strong>
              </div>
              <h3>${event.name}</h3>
              <p>${event.description}</p>
              <div class="tag-row">
                <span class="tag">${event.dj}</span>
                <span class="tag">${formatTime(event.time)}</span>
                <span class="tag">${event.location}</span>
                <span class="tag">${sold}/${event.capacity || "∞"} sold</span>
              </div>
              <div class="event-actions">
                <button class="secondary-action" data-detail="${event.id}" type="button">Details</button>
                <button class="primary-action" data-buy="${event.id}" type="button" ${soldOut ? "disabled" : ""}>${ticket ? "View Ticket" : soldOut ? "Sold Out" : "Fake Pay"}</button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderTicket() {
    const panel = $("#ticketPanel");
    const tickets = userTickets();
    panel.className = tickets.length ? "ticket-grid" : "ticket-empty";

    if (!tickets.length) {
      panel.innerHTML = `
        <h3>No ticket yet for ${activeUser().name}</h3>
        <p>Choose a party and press Fake Pay. To test two people, switch accounts and buy another ticket.</p>
      `;
      return;
    }

    panel.innerHTML = tickets
      .map((ticket) => {
        const event = state.events.find((item) => item.id === ticket.eventId);
        const latestAnnouncement = (state.announcements || [])
          .filter((item) => item.eventId === ticket.eventId)
          .slice(-1)[0];
        return `
          <article class="ticket-card">
            <button class="qr-button" data-expand-ticket="${ticket.code}" type="button" aria-label="Open larger QR for ${event ? event.name : "ticket"}">
              ${drawQrMarkup(ticket.code)}
            </button>
            <div>
              <span class="eyebrow">Valid entry pass</span>
              <h3>${event ? event.name : "Unknown party"}</h3>
              <p>This ticket belongs to <strong>${ticket.name}</strong>. Tap the QR to enlarge it.</p>
              <code class="ticket-code">${ticket.code}</code>
              <div class="ticket-status">${ticketStatusLabel(ticket)}</div>
              <div class="ticket-timeline">${renderTicketTimeline(ticket)}</div>
              <div class="ticket-meta"><span>Time</span><strong>${event ? formatTime(event.time) : "Time TBD"}</strong></div>
              <div class="ticket-meta"><span>Location</span><strong>${event ? event.location : "Location TBD"}</strong></div>
              <div class="ticket-meta"><span>Price</span><strong>${money(ticket.price)}</strong></div>
              ${latestAnnouncement ? `<div class="ticket-alert"><span>Host update</span><strong>${latestAnnouncement.message}</strong></div>` : ""}
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderRewards() {
    const progress = activeUser().attended % 6;
    $("#rewardCount").textContent = `${progress} / 6 parties`;
    $("#rewardMessage").textContent =
      progress === 0 && activeUser().attended > 0
        ? "C$100 discount unlocked for this account's next ticket."
        : `${6 - progress} more ${6 - progress === 1 ? "party" : "parties"} until C$100 off.`;

    $("#rewardTrack").innerHTML = Array.from({ length: 6 })
      .map((_, index) => `<span class="reward-dot ${index < progress ? "filled" : ""}"></span>`)
      .join("");
  }

  function renderHost() {
    renderHostWallet();
    renderHostDashboard();
    renderStaffTools();
    renderInviteLists();
    renderHostOperations();
    setHostTab(activeHostTab);
    $("#hostEventList").innerHTML = state.events
      .map((event) => {
        const guests = filteredGuests(event.id);
        const stats = eventStats(event.id);
        const inviteLink = `${location.origin}${location.pathname}?invite=${encodeURIComponent(event.inviteCode)}#discover`;
        return `
          <article class="host-item">
            <div class="event-topline">
              <strong>${event.name}</strong>
              <span>${event.visibility}${event.inviteListName ? ` - ${event.inviteListName}` : ""} - ${stats.sold}/${event.capacity || "∞"} sold</span>
            </div>
            <p>${formatTime(event.time)} at ${event.location}</p>
            <div class="tag-row">
              <span class="tag">Checked in: ${stats.checkedIn}</span>
              <span class="tag">Temp left: ${stats.temporaryLeft}</span>
              <span class="tag">Checked out: ${stats.checkedOut}</span>
              <span class="tag">Remaining: ${stats.remaining}</span>
            </div>
            <input class="field copy-field" value="${inviteLink}" readonly aria-label="Invite link for ${event.name}" />
            <button class="primary-action full" data-open-scanner="${event.id}" type="button">Open scanner for this party</button>
            <div class="guest-list">
              <strong>Guest list (${guests.length})</strong>
              ${
                guests.length
                  ? guests
                      .map(
                        (ticket) => `
                        <div class="guest-row">
                          <span>
                            <strong>${ticket.name}</strong>
                            <small>${ticket.contact || "No contact"} - ${ticketStatusLabel(ticket)}</small>
                          </span>
                          <code>${ticket.code}</code>
                        </div>
                      `
                      )
                      .join("")
                  : "<p>No paid guests yet.</p>"
              }
            </div>
            <div class="scan-log">
              <strong>Scan history</strong>
              ${renderScanLogs(event.id)}
            </div>
          </article>
        `;
      })
      .join("");
  }

  function eventGuests(eventId) {
    return state.tickets.filter((ticket) => ticket.eventId === eventId);
  }

  function eventStats(eventId) {
    const event = state.events.find((item) => item.id === eventId) || {};
    const guests = eventGuests(eventId);
    const checkedOut = guests.filter((ticket) => ticket.checkedOut).length;
    const temporaryLeft = guests.filter((ticket) => ticket.temporarilyLeft).length;
    const checkedIn = guests.filter((ticket) => ticket.checkedIn).length;
    const sold = guests.length;
    const capacity = Number(event.capacity || 0);
    return {
      sold,
      checkedIn,
      temporaryLeft,
      checkedOut,
      remaining: capacity > 0 ? Math.max(0, capacity - sold) : "∞"
    };
  }

  function renderHostDashboard() {
    const totalSales = state.tickets.reduce((sum, ticket) => sum + Number(ticket.price || 0), 0);
    const checkedIn = state.tickets.filter((ticket) => ticket.checkedIn).length;
    const temporaryLeft = state.tickets.filter((ticket) => ticket.temporarilyLeft).length;
    const checkedOut = state.tickets.filter((ticket) => ticket.checkedOut).length;
    $("#hostDashboard").innerHTML = [
      ["Total sales", money(totalSales)],
      ["Tickets sold", state.tickets.length],
      ["Checked in", checkedIn],
      ["Temporarily left", temporaryLeft],
      ["Checked out", checkedOut],
      ["Events", state.events.length]
    ]
      .map(([label, value]) => `<div class="stat-card"><span>${label}</span><strong>${value}</strong></div>`)
      .join("");
  }

  function setHostTab(tab) {
    activeHostTab = tab;
    $$(".host-tab").forEach((button) => button.classList.toggle("active", button.dataset.hostTab === tab));
    $$(".host-section").forEach((section) => section.classList.toggle("active", section.dataset.hostSection === tab));
  }

  function renderHostOperations() {
    const hasEvent = state.events.length > 0;
    const hasStaff = (state.staffIds || []).length > 0;
    const hasInviteList = (state.inviteLists || []).some((list) => (list.memberIds || []).length > 0);
    const hasTicketSales = state.tickets.length > 0;
    const hasScannerLog = (state.scanLogs || []).length > 0;
    const checklist = [
      ["Events created", hasEvent],
      ["Door staff assigned", hasStaff],
      ["Invite list ready", hasInviteList],
      ["Ticket sales tested", hasTicketSales],
      ["Scanner tested", hasScannerLog]
    ];
    $("#hostChecklist").innerHTML = checklist
      .map(([label, ready]) => `<div class="guest-row"><span><strong>${label}</strong><small>${ready ? "Ready" : "Needs setup"}</small></span><span class="status-pill ${ready ? "ok" : "warn"}">${ready ? "OK" : "TODO"}</span></div>`)
      .join("");

    const eventOptions = state.events.map((event) => `<option value="${event.id}">${event.name}</option>`).join("");
    $("#announcementEventSelect").innerHTML = eventOptions || '<option value="">No events yet</option>';
    $("#exportEventSelect").innerHTML = eventOptions || '<option value="">No events yet</option>';

    const announcements = (state.announcements || []).slice(-6).reverse();
    $("#announcementList").innerHTML = announcements.length
      ? announcements
          .map((item) => {
            const event = state.events.find((candidate) => candidate.id === item.eventId);
            return `<div class="log-row"><span>${event ? event.name : "Event"} - ${new Date(item.createdAt).toLocaleString()}</span><strong>${item.message}</strong></div>`;
          })
          .join("")
      : "<p>No guest updates sent yet.</p>";

    $("#hostOpsCards").innerHTML = state.events
      .map((event) => {
        const stats = eventStats(event.id);
        const capacity = Number(event.capacity || 0);
        const soldPercent = capacity > 0 ? Math.round((stats.sold / capacity) * 100) : 0;
        const health = stats.remaining === 0 ? "Sold out" : soldPercent >= 80 ? "Almost full" : "Selling";
        return `<div class="stat-card"><span>${event.name}</span><strong>${health}</strong><small>${stats.sold}/${event.capacity || "∞"} sold · ${stats.checkedIn} checked in</small></div>`;
      })
      .join("");
  }

  function renderStaffTools() {
    const staffIds = new Set(state.staffIds || []);
    $("#staffUserSelect").innerHTML = state.users
      .filter((user) => !staffIds.has(user.id))
      .map((user) => `<option value="${user.id}">${user.name} (@${user.username})</option>`)
      .join("") || '<option value="">No users available</option>';
    $("#staffList").innerHTML = state.staffIds && state.staffIds.length
      ? state.staffIds
          .map((id) => state.users.find((user) => user.id === id))
          .filter(Boolean)
          .map(
            (user) => `
              <div class="guest-row">
                <span><strong>${user.name}</strong><small>@${user.username} can scan tickets</small></span>
                <button class="text-button" data-remove-staff="${user.id}" type="button">Remove</button>
              </div>
            `
          )
          .join("")
      : "<p>No door staff yet.</p>";
  }

  function filteredGuests(eventId) {
    const query = hostTicketSearch.trim().toLowerCase();
    return eventGuests(eventId).filter((ticket) => {
      const status = ticketStatusLabel(ticket);
      const matchesStatus = hostStatusFilter === "all" || status === hostStatusFilter;
      const matchesQuery =
        !query ||
        `${ticket.name} ${ticket.contact} ${ticket.code} ${status}`.toLowerCase().includes(query);
      return matchesStatus && matchesQuery;
    });
  }

  function renderScanLogs(eventId) {
    const logs = (state.scanLogs || [])
      .filter((log) => log.eventId === eventId)
      .slice(-8)
      .reverse();
    return logs.length
      ? logs
          .map((log) => `<div class="log-row"><span>${new Date(log.createdAt).toLocaleTimeString()}</span><strong>${log.message}</strong></div>`)
          .join("")
      : "<p>No scans yet.</p>";
  }

  function renderTicketTimeline(ticket) {
    const logs = (state.scanLogs || []).filter((log) => log.ticketCode === ticket.code);
    const items = [
      { label: "Paid", active: true, time: ticket.createdAt },
      { label: "Checked in", active: Boolean(ticket.checkedInAt), time: ticket.checkedInAt },
      { label: "Temporarily left", active: Boolean(ticket.temporarilyLeft || logs.some((log) => log.action === "temporary-left")), time: logs.find((log) => log.action === "temporary-left")?.createdAt },
      { label: "Returned", active: Boolean(ticket.reenteredAt), time: ticket.reenteredAt },
      { label: "Checked out", active: Boolean(ticket.checkedOut), time: logs.find((log) => log.action === "checkout")?.createdAt }
    ];
    return items
      .map(
        (item) => `
          <div class="timeline-step ${item.active ? "active" : ""}">
            <span></span>
            <strong>${item.label}</strong>
          </div>
        `
      )
      .join("");
  }

  function activeInviteList() {
    const select = $("#inviteListSelect");
    return state.inviteLists.find((list) => list.id === select.value) || state.inviteLists[0] || null;
  }

  function renderInviteLists() {
    const previousActive = $("#inviteListSelect").value;
    const previousEventList = $("#eventInviteListSelect").value;
    const listOptions = state.inviteLists
      .map((list) => `<option value="${list.id}">${list.name} (${(list.memberIds || []).length})</option>`)
      .join("");
    $("#inviteListSelect").innerHTML = listOptions || '<option value="">No lists yet</option>';
    $("#eventInviteListSelect").innerHTML = `<option value="">No saved invite list</option>${listOptions}`;
    if (previousActive && state.inviteLists.some((list) => list.id === previousActive)) $("#inviteListSelect").value = previousActive;
    if (previousEventList && state.inviteLists.some((list) => list.id === previousEventList)) $("#eventInviteListSelect").value = previousEventList;

    const list = activeInviteList();
    if (!list) {
      $("#inviteListMembers").innerHTML = "<p>Create an invite list to start adding people.</p>";
      $("#userSearchResults").innerHTML = "";
      return;
    }

    const members = (list.memberIds || [])
      .map((id) => state.users.find((user) => user.id === id))
      .filter(Boolean);

    $("#inviteListMembers").innerHTML = `
      <strong>${list.name} members (${members.length})</strong>
      ${
        members.length
          ? members
              .map(
                (user) => `
                <div class="guest-row">
                  <span>
                    <strong>${user.name}</strong>
                    <small>@${user.username} - ${user.contact}</small>
                  </span>
                  <button class="text-button" data-remove-member="${user.id}" type="button">Remove</button>
                </div>
              `
              )
              .join("")
          : "<p>No people in this list yet.</p>"
      }
    `;

    renderUserSearchResults();
  }

  function renderUserSearchResults() {
    const query = $("#userSearchInput").value.trim().toLowerCase();
    const list = activeInviteList();
    if (!list || query.length < 2) {
      $("#userSearchResults").innerHTML = query.length ? "<p>Type at least 2 characters.</p>" : "";
      return;
    }

    const memberIds = new Set(list.memberIds || []);
    const matches = state.users
      .filter((user) => !memberIds.has(user.id))
      .filter((user) => `${user.name} ${user.username} ${user.contact}`.toLowerCase().includes(query))
      .slice(0, 8);

    $("#userSearchResults").innerHTML = matches.length
      ? matches
          .map(
            (user) => `
            <button class="search-result" data-add-member="${user.id}" type="button">
              <strong>${user.name}</strong>
              <span>@${user.username} - ${user.contact}</span>
            </button>
          `
          )
          .join("")
      : "<p>No users found. They need to sign up first.</p>";
  }

  function renderHostWallet() {
    const paidTickets = state.tickets.filter((ticket) => ticket && ticket.code);
    const total = paidTickets.reduce((sum, ticket) => sum + Number(ticket.price || 0), 0);
    const checkedIn = paidTickets.filter((ticket) => ticket.checkedIn).length;
    $("#hostEarnings").textContent = money(total);
    $("#hostEarningsMeta").textContent =
      paidTickets.length === 0
        ? "No ticket sales yet."
        : `${paidTickets.length} paid ${paidTickets.length === 1 ? "ticket" : "tickets"} - ${checkedIn} checked in`;
  }

  function drawQrMarkup(code) {
    return `
      <div class="qr qr-image-wrap" data-qr-code="${code}" aria-label="Scannable QR code for ${code}"></div>
    `;
  }

  function ticketStatusLabel(ticket) {
    if (ticket.checkedOut) return "checked out";
    if (ticket.temporarilyLeft) return "temporarily left";
    if (ticket.exitRequest && ticket.exitRequest.status === "pending") return "waiting for exit answer";
    if (ticket.checkedIn) return "checked in";
    return "paid";
  }

  function addScanLog(ticket, action, message) {
    state.scanLogs = state.scanLogs || [];
    state.scanLogs.push({
      id: makeId("log"),
      eventId: ticket.eventId,
      ticketCode: ticket.code,
      userId: ticket.userId,
      scannerUserId: activeUser().id,
      action,
      message,
      createdAt: Date.now()
    });
    if (state.scanLogs.length > 500) state.scanLogs = state.scanLogs.slice(-500);
  }

  function exitResultMessage(ticket) {
    if (!ticket || !ticket.exitRequest) return "";
    if (ticket.exitRequest.status === "temporary_left") return `${ticket.name} has temporarily left the party.`;
    if (ticket.exitRequest.status === "checked_out") return `${ticket.name} has checked out of the party.`;
    return "";
  }

  function checkPendingExitPrompt() {
    const pendingTicket = state.tickets.find(
      (ticket) =>
        ticket.userId === activeUser().id &&
        ticket.exitRequest &&
        ticket.exitRequest.status === "pending" &&
        !ticket.checkedOut
    );
    const dialog = $("#exitPromptDialog");
    if (!pendingTicket) {
      if (dialog && dialog.open) dialog.close();
      return;
    }

    const event = state.events.find((item) => item.id === pendingTicket.eventId);
    $("#exitPromptParty").textContent = event ? event.name : "this party";
    $("#exitPromptTicketCode").textContent = pendingTicket.code;
    dialog.dataset.ticketCode = pendingTicket.code;
    if (!dialog.open) dialog.showModal();
  }

  function answerExitPrompt(willReturn) {
    const code = $("#exitPromptDialog").dataset.ticketCode;
    const ticket = state.tickets.find((item) => item.code === code && item.userId === activeUser().id);
    if (!ticket || !ticket.exitRequest || ticket.exitRequest.status !== "pending") return;

    ticket.exitRequest.status = willReturn ? "temporary_left" : "checked_out";
    ticket.exitRequest.respondedAt = Date.now();
    ticket.temporarilyLeft = willReturn;
    ticket.checkedOut = !willReturn;
    ticket.checkedIn = false;
    addScanLog(ticket, willReturn ? "temporary-left" : "checkout", willReturn ? `${ticket.name} temporarily left` : `${ticket.name} checked out`);
    saveState();
    $("#exitPromptDialog").close();
    toast(willReturn ? "Door staff notified: you are coming back." : "Door staff notified: you checked out.");
    render();
  }

  function updateActiveExitRequestNotice() {
    if (!activeExitRequestCode || !$("#scanDialog").open) return;
    const ticket = state.tickets.find((item) => item.code === activeExitRequestCode);
    const message = exitResultMessage(ticket);
    if (!message) return;
    const result = $("#scanResult");
    result.className = ticket.checkedOut ? "scan-result bad" : "scan-result ok";
    result.textContent = message;
    activeExitRequestCode = null;
    renderHost();
  }

  function openLargeTicket(code) {
    const ticket = state.tickets.find((item) => item.code === code);
    if (!ticket) return;
    const event = state.events.find((item) => item.id === ticket.eventId);
    $("#largeTicketContent").innerHTML = `
      <span class="eyebrow">Large QR</span>
      <h2>${event ? event.name : "Ticket"}</h2>
      <p>Show this at the door. Staff should also check the name: <strong>${ticket.name}</strong>.</p>
      <div class="large-qr-wrap">${drawQrMarkup(ticket.code)}</div>
      <code class="ticket-code">${ticket.code}</code>
    `;
    $("#largeTicketDialog").showModal();
    hydrateQrCodes();
  }

  function hydrateQrCodes() {
    $$("[data-qr-code]").forEach((element) => {
      const code = element.dataset.qrCode;
      element.innerHTML = "";
      if (window.QRCode) {
        new QRCode(element, {
          text: code,
          width: 320,
          height: 320,
          colorDark: "#11110f",
          colorLight: "#f7f1de",
          correctLevel: QRCode.CorrectLevel.H
        });
        return;
      }
      element.innerHTML = `<div class="qr-fallback">${code}</div>`;
    });
  }

  function createQrMatrix(text) {
    const size = 21;
    const modules = Array.from({ length: size }, () => Array(size).fill(false));
    const reserved = Array.from({ length: size }, () => Array(size).fill(false));
    const set = (x, y, value, reserve = true) => {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      modules[y][x] = Boolean(value);
      if (reserve) reserved[y][x] = true;
    };

    addFinder(0, 0);
    addFinder(size - 7, 0);
    addFinder(0, size - 7);
    for (let i = 8; i < size - 8; i++) {
      set(i, 6, i % 2 === 0);
      set(6, i, i % 2 === 0);
    }
    set(8, size - 8, true);
    reserveFormat();

    const codewords = makeQrCodewords(text);
    const bits = [];
    codewords.forEach((byte) => {
      for (let index = 7; index >= 0; index--) bits.push((byte >> index) & 1);
    });
    let bitIndex = 0;
    let upward = true;

    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right -= 1;
      for (let vertical = 0; vertical < size; vertical++) {
        const y = upward ? size - 1 - vertical : vertical;
        for (let dx = 0; dx < 2; dx++) {
          const x = right - dx;
          if (reserved[y][x]) continue;
          const raw = bitIndex < bits.length ? bits[bitIndex] === 1 : false;
          const masked = raw !== ((x + y) % 2 === 0);
          set(x, y, masked, false);
          bitIndex += 1;
        }
      }
      upward = !upward;
    }

    addFormatInfo();
    return modules;

    function addFinder(x, y) {
      for (let yy = -1; yy <= 7; yy++) {
        for (let xx = -1; xx <= 7; xx++) {
          const inBounds = x + xx >= 0 && y + yy >= 0 && x + xx < size && y + yy < size;
          if (!inBounds) continue;
          const on = xx >= 0 && xx <= 6 && yy >= 0 && yy <= 6 && (xx === 0 || xx === 6 || yy === 0 || yy === 6 || (xx >= 2 && xx <= 4 && yy >= 2 && yy <= 4));
          set(x + xx, y + yy, on);
        }
      }
    }

    function reserveFormat() {
      for (let i = 0; i < 9; i++) {
        if (i !== 6) {
          reserved[8][i] = true;
          reserved[i][8] = true;
        }
      }
      for (let i = 0; i < 8; i++) {
        reserved[8][size - 1 - i] = true;
        reserved[size - 1 - i][8] = true;
      }
    }

    function addFormatInfo() {
      const format = 0x77c4;
      const bit = (i) => ((format >> i) & 1) === 1;
      for (let i = 0; i <= 5; i++) set(i, 8, bit(i));
      set(7, 8, bit(6));
      set(8, 8, bit(7));
      set(8, 7, bit(8));
      for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
      set(8, size - 8, true);
    }
  }

  function makeQrCodewords(text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    const bits = [];
    const pushBits = (value, length) => {
      for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1);
    };

    pushBits(0b0100, 4);
    pushBits(bytes.length, 8);
    bytes.forEach((byte) => pushBits(byte, 8));
    while (bits.length < 152 && bits.length % 8 !== 4) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      data.push(bits.slice(i, i + 8).reduce((value, bit) => (value << 1) | bit, 0));
    }
    while (data.length < 19) data.push(data.length % 2 === 0 ? 0xec : 0x11);
    return data.slice(0, 19).concat(reedSolomon(data.slice(0, 19), 7));
  }

  function reedSolomon(data, degree) {
    const generator = rsGenerator(degree);
    const result = Array(degree).fill(0);
    data.forEach((byte) => {
      const factor = byte ^ result.shift();
      result.push(0);
      generator.forEach((coefficient, index) => {
        result[index] ^= gfMultiply(coefficient, factor);
      });
    });
    return result;
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = [1, gfPow(2, i)];
      const product = Array(poly.length + 1).fill(0);
      poly.forEach((a, ai) => {
        next.forEach((b, bi) => {
          product[ai + bi] ^= gfMultiply(a, b);
        });
      });
      poly = product;
    }
    return poly.slice(1);
  }

  function gfPow(value, power) {
    let result = 1;
    for (let i = 0; i < power; i++) result = gfMultiply(result, value);
    return result;
  }

  function gfMultiply(left, right) {
    let result = 0;
    let a = left;
    let b = right;
    while (b > 0) {
      if (b & 1) result ^= a;
      a <<= 1;
      if (a & 0x100) a ^= 0x11d;
      b >>= 1;
    }
    return result;
  }

  function openEvent(eventId) {
    const event = state.events.find((item) => item.id === eventId);
    const ticket = userTicketFor(eventId);
    const sold = eventGuests(event.id).length;
    const soldOut = Number(event.capacity || 0) > 0 && sold >= Number(event.capacity || 0) && !ticket;
    const inviteLink = `${location.origin}${location.pathname}?invite=${encodeURIComponent(event.inviteCode)}#discover`;
    $("#eventDetail").innerHTML = `
      <div class="detail-layout">
        <div class="detail-image" style="--image: url('${event.image}')"></div>
        <div class="detail-panel">
          <span class="eyebrow">${event.visibility === "public" ? "Public nearby" : "Private invite only"}</span>
          <h2>${event.name}</h2>
          <p>${event.description}</p>
          <div class="tag-row">
            <span class="tag">${event.dj}</span>
            <span class="tag">${event.drinks}</span>
            <span class="tag">${formatTime(event.time)}</span>
            <span class="tag">${event.location}</span>
          </div>
          <p><strong>${money(event.price)}</strong> flat price for everyone. No refunds unless the host authorizes it.</p>
          <p><strong>${sold}/${event.capacity || "∞"} tickets sold.</strong> ${soldOut ? "This party is sold out." : "Tickets are still available."}</p>
          <label class="label">Private invite link <input class="field" value="${inviteLink}" readonly /></label>
          <button class="primary-action full" data-buy="${event.id}" type="button" ${soldOut ? "disabled" : ""}>${ticket ? "View Ticket" : soldOut ? "Sold Out" : "Fake Pay and Get Ticket"}</button>
        </div>
      </div>
    `;
    $("#eventDialog").showModal();
  }

  async function buyTicket(eventId) {
    const user = activeUser();
    const event = state.events.find((item) => item.id === eventId);
    let ticket = userTicketFor(eventId);

    if (!event) {
      toast("Could not find that event.");
      return;
    }
    const soldOut = Number(event.capacity || 0) > 0 && eventGuests(event.id).length >= Number(event.capacity || 0);
    if (!ticket && soldOut) {
      toast("This party is sold out.");
      return;
    }

    if (!ticket) {
      try {
        saveLocalState();
        await syncStateToServer();
        const response = await fetch("/api/tickets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ eventId, userId: user.id })
        });
        const payload = await response.json();
        if (!response.ok || !payload.ok) throw new Error(payload.error || "Ticket server failed");
        state = normalizeState({ ...payload.state, activeUserId: user.id });
        saveLocalState();
        ticket = payload.ticket;
        toast(`Server ticket created: ${ticket.code}`);
      } catch (error) {
        ticket = createLocalTicket(event, user);
        toast(`Ticket created: ${ticket.code}`);
      }
    }

    $("#eventDialog").close();
    activateView("ticket");
    render();
  }

  function activateView(viewId) {
    $$(".view").forEach((view) => view.classList.toggle("active", view.id === viewId));
    $$("[data-view-link]").forEach((link) => link.classList.toggle("active", link.dataset.viewLink === viewId));
    history.replaceState(null, "", `#${viewId}`);
  }

  function openCreateEvent() {
    const input = $("[name='time']");
    if (!input.value) input.value = "2026-05-24T22:00";
    $("#createEventDialog").showModal();
  }

  async function openScanner(eventId) {
    await loadSharedState();
    activeScanEventId = eventId;
    activeExitRequestCode = null;
    const event = state.events.find((item) => item.id === eventId);
    $("#scanPartyTitle").textContent = event ? event.name : "Door Check";
    $("#scanPartyMeta").textContent = event
      ? `${formatTime(event.time)} at ${event.location}. Only this party's tickets validate here.`
      : "Only tickets for this party will validate here.";
    $("#scanInput").value = "";
    $("#scanResult").className = "scan-result";
    $("#scanResult").textContent = "Waiting for a ticket code.";
    $("#scanDialog").showModal();
    renderHost();
  }

  function checkCode(rawCode) {
    const code = rawCode.trim().toUpperCase();
    const ticket = state.tickets.find((item) => item.code === code);
    const result = $("#scanResult");
    $("#scanInput").value = code;

    if (!activeScanEventId) {
      result.className = "scan-result bad";
      result.textContent = "Choose a hosted party first, then scan from that party's scanner.";
      return;
    }

    if (!ticket) {
      result.className = "scan-result bad";
      result.textContent = "Invalid code. Do not allow entry.";
      return;
    }

    const event = state.events.find((item) => item.id === ticket.eventId);
    const scanEvent = state.events.find((item) => item.id === activeScanEventId);
    if (ticket.eventId !== activeScanEventId) {
      result.className = "scan-result bad";
      result.textContent = `Ticket belongs to ${event ? event.name : "another party"}, not ${scanEvent ? scanEvent.name : "this party"}. Do not allow entry.`;
      return;
    }

    if (ticket.checkedOut) {
      result.className = "scan-result bad";
      result.textContent = `${ticket.name} already checked out of ${event.name}. Do not allow re-entry.`;
      addScanLog(ticket, "blocked", `Blocked checked-out ticket for ${ticket.name}`);
      saveState();
      return;
    }

    const scanMode = $("#scanModeSelect").value;

    if (scanMode === "exit" && !ticket.checkedIn) {
      result.className = "scan-result bad";
      result.textContent = `${ticket.name} is not currently checked in, so they cannot exit.`;
      addScanLog(ticket, "exit-blocked", `Exit blocked for ${ticket.name}`);
      saveState();
      return;
    }

    if (scanMode === "entry" && ticket.checkedIn) {
      result.className = "scan-result bad";
      result.textContent = `${ticket.name} is already inside. Use Exit mode if they are leaving.`;
      return;
    }

    if (scanMode === "reentry" && !ticket.temporarilyLeft) {
      result.className = "scan-result bad";
      result.textContent = `${ticket.name} is not marked temporarily left. Re-entry not allowed in this mode.`;
      return;
    }

    if (ticket.temporarilyLeft) {
      ticket.temporarilyLeft = false;
      ticket.checkedIn = true;
      ticket.reenteredAt = new Date().toISOString();
      addScanLog(ticket, "reentry", `${ticket.name} returned to ${event.name}`);
      saveState();
      renderHost();
      result.className = "scan-result ok";
      result.textContent = `${ticket.name} returned to ${event.name}. Allow re-entry.`;
      return;
    }

    if (ticket.checkedIn && scanMode !== "entry") {
      ticket.exitRequest = {
        status: "pending",
        requestedAt: Date.now(),
        scannerEventId: activeScanEventId
      };
      activeExitRequestCode = ticket.code;
      addScanLog(ticket, "exit-request", `Exit question sent to ${ticket.name}`);
      saveState();
      renderHost();
      result.className = "scan-result";
      result.textContent = `Exit request sent to ${ticket.name}: "Will you come back?" Waiting for answer.`;
      return;
    }

    ticket.checkedIn = true;
    ticket.checkedInAt = new Date().toISOString();
    ticket.temporarilyLeft = false;
    addScanLog(ticket, "entry", `${ticket.name} checked in to ${event.name}`);
    saveState();
    renderHost();
    result.className = "scan-result ok";
    result.textContent = `Valid for ${ticket.name} at ${event.name}. Check name before entry.`;
  }

  function loadQrDecoder() {
    if (window.jsQR || "BarcodeDetector" in window) return Promise.resolve(true);
    if (loadQrDecoder.promise) return loadQrDecoder.promise;

    $("#scanResult").className = "scan-result";
    $("#scanResult").textContent = "Loading QR scanner...";
    loadQrDecoder.promise = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "jsQR.min.js?v=20";
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
    return loadQrDecoder.promise;
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $("#scanResult").className = "scan-result bad";
      $("#scanResult").textContent = "Camera is not available in this browser. Type the code instead.";
      return;
    }

    try {
      const decoderReady = await loadQrDecoder();
      if (!decoderReady) {
        $("#scanResult").className = "scan-result bad";
        $("#scanResult").textContent = "Could not load the QR decoder. Check internet, then try again or type the code.";
        return;
      }
      if ("BarcodeDetector" in window) {
        nativeDetector = new BarcodeDetector({ formats: ["qr_code"] });
      }
      scanStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false
      });
      const video = $("#scanVideo");
      video.srcObject = scanStream;
      video.hidden = false;
      await video.play();
      $("#startCameraBtn").disabled = true;
      $("#stopCameraBtn").disabled = false;
      $("#scanResult").className = "scan-result";
      $("#scanResult").textContent = "Camera is live. Point it at an Eventura QR.";
      scanLoop();
    } catch {
      $("#scanResult").className = "scan-result bad";
      $("#scanResult").textContent = "Camera permission failed. Type the ticket code instead.";
    }
  }

  function stopCamera() {
    cancelAnimationFrame(scanFrame);
    scanFrame = 0;
    if (scanStream) scanStream.getTracks().forEach((track) => track.stop());
    scanStream = null;
    $("#scanVideo").hidden = true;
    $("#startCameraBtn").disabled = false;
    $("#stopCameraBtn").disabled = true;
  }

  async function scanLoop() {
    const video = $("#scanVideo");
    const canvas = $("#scanCanvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });

    if (!scanStream || video.readyState < 2) {
      scanFrame = requestAnimationFrame(scanLoop);
      return;
    }

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);

    if (window.jsQR) {
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const found = window.jsQR(image.data, image.width, image.height);
      if (found && found.data) {
        checkCode(found.data);
        stopCamera();
        return;
      }
    } else if (nativeDetector) {
      const found = await nativeDetector.detect(canvas);
      if (found[0] && found[0].rawValue) {
        checkCode(found[0].rawValue);
        stopCamera();
        return;
      }
    }

    scanFrame = requestAnimationFrame(scanLoop);
  }

  async function scanPhoto(file) {
    if (!file) return;
    const decoderReady = await loadQrDecoder();
    if (!decoderReady) {
      $("#scanResult").className = "scan-result bad";
      $("#scanResult").textContent = "Could not load local QR scanner file. Refresh this page, then try again.";
      return;
    }

    const image = new Image();
    image.onload = async () => {
      const canvas = $("#scanCanvas");
      const context = canvas.getContext("2d", { willReadFrequently: true });
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      context.drawImage(image, 0, 0);

      if (window.jsQR) {
        const data = context.getImageData(0, 0, canvas.width, canvas.height);
        const found = window.jsQR(data.data, data.width, data.height);
        if (found && found.data) {
          checkCode(found.data);
          return;
        }
      }

      if ("BarcodeDetector" in window) {
        const detector = new BarcodeDetector({ formats: ["qr_code"] });
        const found = await detector.detect(canvas);
        if (found[0] && found[0].rawValue) {
          checkCode(found[0].rawValue);
          return;
        }
      }

      $("#scanResult").className = "scan-result bad";
      $("#scanResult").textContent = "No QR found in that image. Try a clearer photo or type the code.";
    };
    image.src = URL.createObjectURL(file);
  }

  function exportGuestsCsv(eventId) {
    const event = state.events.find((item) => item.id === eventId);
    if (!event) {
      toast("Choose an event to export.");
      return;
    }
    const rows = [
      ["Event", "Guest", "Email", "Code", "Status", "Paid", "Created At"],
      ...eventGuests(event.id).map((ticket) => [
        event.name,
        ticket.name,
        ticket.contact || "",
        ticket.code,
        ticketStatusLabel(ticket),
        ticket.price || 0,
        new Date(ticket.createdAt || Date.now()).toISOString()
      ])
    ];
    const csv = rows
      .map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${makeUsername(event.name)}-guests.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast("Guest CSV downloaded.");
  }

  document.addEventListener("click", (event) => {
    const link = event.target.closest("[data-view-link]");
    const detail = event.target.closest("[data-detail]");
    const buy = event.target.closest("[data-buy]");
    const filter = event.target.closest("[data-filter]");
    const scanner = event.target.closest("[data-open-scanner]");
    const addMember = event.target.closest("[data-add-member]");
    const removeMember = event.target.closest("[data-remove-member]");
    const removeStaff = event.target.closest("[data-remove-staff]");
    const expandTicket = event.target.closest("[data-expand-ticket]");
    const hostTab = event.target.closest("[data-host-tab]");

    if (link) {
      event.preventDefault();
      activateView(link.dataset.viewLink);
    }

    if (detail) openEvent(detail.dataset.detail);
    if (buy) buyTicket(buy.dataset.buy);
    if (scanner) openScanner(scanner.dataset.openScanner);
    if (expandTicket) openLargeTicket(expandTicket.dataset.expandTicket);
    if (hostTab) setHostTab(hostTab.dataset.hostTab);
    if (addMember) {
      const list = activeInviteList();
      if (list) {
        list.memberIds = Array.from(new Set([...(list.memberIds || []), addMember.dataset.addMember]));
        saveState();
        renderInviteLists();
        toast("Person added to invite list.");
      }
    }
    if (removeMember) {
      const list = activeInviteList();
      if (list) {
        list.memberIds = (list.memberIds || []).filter((id) => id !== removeMember.dataset.removeMember);
        saveState();
        renderInviteLists();
        toast("Person removed from invite list.");
      }
    }
    if (removeStaff) {
      state.staffIds = (state.staffIds || []).filter((id) => id !== removeStaff.dataset.removeStaff);
      saveState();
      renderStaffTools();
      toast("Door staff removed.");
    }

    if (filter) {
      activeFilter = filter.dataset.filter;
      $$("[data-filter]").forEach((button) => button.classList.toggle("active", button === filter));
      renderEvents();
    }
  });

  $("#accountSelect").addEventListener("change", (event) => {
    if (event.target.value === "new") {
      creatingAccount = true;
      $("#profileNameInput").value = "";
      $("#profilePhoneInput").value = "";
      $("#profileUsernameInput").value = "";
      $("#profilePasswordInput").value = "";
      $("#profileDialog").showModal();
      event.target.value = activeUser().id;
      return;
    }
    state.activeUserId = event.target.value;
    saveState();
    toast(`Switched to ${activeUser().name}.`);
    render();
  });

  $("#editProfileBtn").addEventListener("click", () => {
    creatingAccount = false;
    $("#profileNameInput").value = activeUser().name;
    $("#profilePhoneInput").value = activeUser().contact;
    $("#profileUsernameInput").value = activeUser().username || makeUsername(activeUser().name);
    $("#profilePasswordInput").value = "";
    $("#profileDialog").showModal();
  });

  $("#profileForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("#profileNameInput").value.trim();
    const contact = $("#profilePhoneInput").value.trim().toLowerCase();
    const username = makeUsername($("#profileUsernameInput").value || contact);
    const password = $("#profilePasswordInput").value;
    const duplicate = state.users.find(
      (user) =>
        user.id !== state.activeUserId &&
        user.username === username &&
        String(user.contact || "").toLowerCase() !== contact
    );
    if (duplicate) {
      toast("That username is already taken.");
      return;
    }

    try {
      await signInWithEmail({ name, contact, username, password });
      creatingAccount = false;
      $("#profileDialog").close();
      toast("Signed in. Your data will restore when you come back.");
      render();
    } catch (error) {
      toast(error.message);
    }
  });

  $$("[data-close]").forEach((button) => {
    button.addEventListener("click", () => button.closest("dialog").close());
  });

  $("#openCreateEventBtn").addEventListener("click", openCreateEvent);
  $("#hostCreateEventBtn").addEventListener("click", openCreateEvent);
  $("#cashoutBtn").addEventListener("click", () => {
    toast("Cashout is a prototype button. Bank payouts are not connected yet.");
  });
  $("#announcementForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const eventId = $("#announcementEventSelect").value;
    const message = $("#announcementText").value.trim();
    if (!eventId || !message) return;
    state.announcements = state.announcements || [];
    state.announcements.push({
      id: makeId("update"),
      eventId,
      hostUserId: activeUser().id,
      message,
      createdAt: Date.now()
    });
    if (state.announcements.length > 200) state.announcements = state.announcements.slice(-200);
    $("#announcementText").value = "";
    saveState();
    renderHostOperations();
    renderTicket();
    toast("Guest update posted.");
  });
  $("#exportGuestForm").addEventListener("submit", (event) => {
    event.preventDefault();
    exportGuestsCsv($("#exportEventSelect").value);
  });
  $("#staffForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const staffUserId = $("#staffUserSelect").value;
    if (!staffUserId) return;
    state.staffIds = Array.from(new Set([...(state.staffIds || []), staffUserId]));
    saveState();
    renderStaffTools();
    toast("Door staff added.");
  });
  $("#hostTicketSearch").addEventListener("input", (event) => {
    hostTicketSearch = event.target.value;
    renderHost();
  });
  $("#hostStatusFilter").addEventListener("change", (event) => {
    hostStatusFilter = event.target.value;
    renderHost();
  });
  $("#inviteListForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const name = $("#inviteListNameInput").value.trim();
    if (!name) return;
    const list = { id: makeId("list"), name, memberIds: [], createdAt: Date.now() };
    state.inviteLists.push(list);
    $("#inviteListNameInput").value = "";
    saveState();
    renderInviteLists();
    $("#inviteListSelect").value = list.id;
    renderInviteLists();
    toast("Invite list created.");
  });
  $("#inviteListSelect").addEventListener("change", renderInviteLists);
  $("#userSearchInput").addEventListener("input", renderUserSearchResults);
  $("#startCameraBtn").addEventListener("click", startCamera);
  $("#stopCameraBtn").addEventListener("click", stopCamera);
  $("#closeScanBtn").addEventListener("click", () => {
    stopCamera();
    activeScanEventId = null;
    activeExitRequestCode = null;
    $("#scanDialog").close();
  });
  $("#scanBtn").addEventListener("click", () => checkCode($("#scanInput").value));
  $("#scanPhotoInput").addEventListener("change", (event) => scanPhoto(event.target.files[0]));
  $("#eventImageFileInput").addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      uploadedEventImage = reader.result;
      toast("Flyer image loaded for this event.");
    };
    reader.readAsDataURL(file);
  });
  $("#exitYesBtn").addEventListener("click", () => answerExitPrompt(true));
  $("#exitNoBtn").addEventListener("click", () => answerExitPrompt(false));

  $("#createEventForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const visibility = form.get("visibility");
    const inviteListId = form.get("inviteListId");
    const inviteList = state.inviteLists.find((list) => list.id === inviteListId);
    const invitedUserIds = visibility === "private" && inviteList ? [...(inviteList.memberIds || [])] : [];
    state.events.unshift({
      id: `event-${Date.now()}`,
      name: form.get("name").trim(),
      visibility,
      invited: false,
      inviteCode: makeInviteCode(form.get("name")),
      inviteListId: inviteList ? inviteList.id : "",
      inviteListName: inviteList ? inviteList.name : "",
      invitedUserIds,
      dj: form.get("dj").trim(),
      price: Number(form.get("price")) || 500,
      capacity: Math.max(1, Number(form.get("capacity")) || 150),
      location: form.get("location").trim(),
      time: form.get("time"),
      drinks: form.get("drinks").trim(),
      description: form.get("description").trim(),
      image: uploadedEventImage || form.get("image").trim() || "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?auto=format&fit=crop&w=1200&q=80"
    });
    uploadedEventImage = "";
    $("#eventImageFileInput").value = "";
    saveState();
    event.currentTarget.reset();
    $("#createEventDialog").close();
    toast("Prototype event published.");
    render();
  });

  async function initialize() {
    const restored = await restoreSession();
    if (!restored) await loadSharedState();
    const initialView = location.hash.replace("#", "") || "discover";
    activateView($("#" + initialView) ? initialView : "discover");
    render();
    window.setInterval(async () => {
      if (!$("#host").classList.contains("active") && !$("#scanDialog").open) return;
      await loadSharedState();
      renderHost();
      updateActiveExitRequestNotice();
    }, 3500);
    window.setInterval(async () => {
      if ($("#host").classList.contains("active") || $("#scanDialog").open) return;
      await loadSharedState();
      renderAccount();
      renderEvents();
      renderTicket();
      renderRewards();
      checkPendingExitPrompt();
    }, 3500);
  }

  initialize().catch((error) => {
    const errorBox = $("#appError");
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.textContent = `App load error: ${error.message}`;
    }
  });
})();
