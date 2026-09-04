// EDMRS Frontend Controller logic

// Application State
let currentUser = null;
let currentConfig = { categories: [], departments: [], maxSize: 26214400, retention: 90 };
let currentSelectedFile = null;
let compiledScansQueue = []; // Scanned page items for compilation

// API Base URL (Assumed same host since we serve static files)
const API_URL = '';

// Helper: Convert Base64 data to File object for upload pipeline
function base64ToFile(base64, filename, mimeType) {
  const byteString = atob(base64);
  const ab = new ArrayBuffer(byteString.length);
  const ia = new Uint8Array(ab);
  for (let i = 0; i < byteString.length; i++) {
    ia[i] = byteString.charCodeAt(i);
  }
  return new File([ab], filename, { type: mimeType });
}

// Format bytes helper
// Returns a ready-to-insert <span> pill for a document status, with a
// small icon and consistent coloring — used across search results, the
// dashboard doc table, and access requests so status pills always look
// the same everywhere in the app.
function statusBadgeHtml(status) {
  const map = {
    'Approved':       { cls: 'badge-approved',  iconName: 'check' },
    'Pending Review': { cls: 'badge-pending',    iconName: 'clock' },
    'Pending':        { cls: 'badge-pending',    iconName: 'clock' },
    'Rejected':       { cls: 'badge-rejected',   iconName: 'x' },
    'Archived':       { cls: 'badge-archived',   iconName: 'archive' },
    'Superseded':     { cls: 'badge-superseded', iconName: 'refresh' }
  };
  const meta = map[status] || { cls: 'badge-pending', iconName: 'clock' };
  return `<span class="badge ${meta.cls}">${icon(meta.iconName, 12)} ${status}</span>`;
}

// Small colored circle with a person's initial — used next to usernames in
// tables (Access Requests, User Management) for a more polished, "who did
// this" at-a-glance look, similar to avatar chips in modern SaaS dashboards.
// ── Icon system ───────────────────────────────────────────────────────────
// Emoji render very differently (and often quite ugly/cartoonish) across
// Windows/Mac/mobile browsers, which is why the UI looked inconsistent.
// These are small, consistent inline SVG line-icons instead — same look
// everywhere, colored via currentColor so they inherit the surrounding
// text color automatically.
const ICONS = {
  bolt: '<path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  upload: '<path d="M12 21V9"/><path d="m7 14 5-5 5 5"/><path d="M5 21h14"/>',
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 13h4"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  clipboard: '<rect x="6" y="4" width="12" height="16" rx="2"/><path d="M9 4V3a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1"/><path d="M9 11h6M9 15h6"/>',
  scroll: '<path d="M8 3h10a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2"/><path d="M8 21a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2"/><path d="M4 3h4v6H4z"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18"/><path d="M6 6l12 12"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>',
  camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
  monitor: '<rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  fileText: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M6 3h8l6 6v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M9 13h6M9 17h6"/>',
  alertTriangle: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m5 5 14 14"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.9-6.2-3.3-6.2 3.3 1.2-6.9-5-4.9 6.9-1z"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6M14 11v6"/>',
  printer: '<path d="M6 9V3h12v6"/><rect x="4" y="9" width="16" height="8" rx="1"/><path d="M6 17h12v5H6z"/>',
  bug: '<rect x="8" y="6" width="8" height="12" rx="4"/><path d="M12 2v4M5 10H3M5 15H3M21 10h-2M21 15h-2M8 10 5.5 7.5M16 10l2.5-2.5M8 15l-2.5 2.5M16 15l2.5 2.5"/>',
  mailboxEmpty: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M3 8l9 6 9-6"/>',
  idCard: '<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="12" r="2"/><path d="M6 16.5c0-1.5 1-2.5 2-2.5s2 1 2 2.5"/><path d="M14 10h5M14 14h5"/>',
  badge: '<circle cx="12" cy="8" r="6"/><path d="m9 13.5-1.5 7L12 18l4.5 2.5-1.5-7"/>',
  sparkles: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><path d="m6.3 6.3 1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4"/><circle cx="12" cy="12" r="2.5"/>',
  arrowUp: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
  celebration: '<path d="M8 3v4M3 8h4M18.5 3.5 15 7M21 12h-4M13.5 5.5 17 9"/><path d="M4 20 20 4"/><path d="M13 20a7 7 0 0 0-9-9"/>',
  hamburger: '<path d="M3 6h18M3 12h18M3 18h18"/>',
};

function icon(name, size = 16) {
  const paths = ICONS[name] || '';
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

const AVATAR_COLORS = ['#2563eb', '#12b76a', '#d97706', '#db2777', '#8b5cf6', '#0891b2'];
function avatarHtml(name) {
  if (!name) return '';
  const initial = name.trim().charAt(0).toUpperCase();
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  const color = AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
  return `<span class="avatar-chip" style="background:${color}">${initial}</span>`;
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// Core Initialization
document.addEventListener('DOMContentLoaded', () => {
  initApp();
});

async function initApp() {
  await fetchSystemConfig();
  await checkSession();
  setupEventListeners();
  setupDeveloperSwitcher();
}

// Session Management
async function checkSession() {
  try {
    const res = await fetch(`${API_URL}/api/auth/me`);
    const data = await res.json();
    if (data.user) {
      currentUser = data.user;
      showScreen('dashboardScreen');
      setupDashboardUI();
    } else {
      currentUser = null;
      showScreen('loginScreen');
    }
  } catch (err) {
    console.error('Session check failed:', err);
    showScreen('loginScreen');
  }
}

async function fetchSystemConfig() {
  try {
    const res = await fetch(`${API_URL}/api/config`);
    const data = await res.json();
    currentConfig = data;
    
    // Update maxSize label in dropzone
    document.getElementById('maxSizeLabel').innerText = (data.maxSize / (1024 * 1024)).toFixed(0) + ' MB';
    
    // Populate select elements
    populateDropdowns();
  } catch (err) {
    console.error('Failed to load system config:', err);
  }
}

function populateDropdowns() {
  const catSelects = [
    document.getElementById('filterCategory'),
    document.getElementById('docCategory'),
    document.getElementById('editMetaCategory')
  ];
  const deptSelects = [
    document.getElementById('filterDepartment'),
    document.getElementById('docDepartment'),
    document.getElementById('editMetaDepartment'),
    document.getElementById('dashDocDepartment'),
    document.getElementById('signupDepartment')
  ];

  catSelects.forEach(sel => {
    if (!sel) return;
    // Keep first option (e.g. All Types or empty prompt)
    const firstOpt = sel.options[0];
    sel.innerHTML = '';
    if (firstOpt) sel.appendChild(firstOpt);
    currentConfig.categories.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c;
      opt.innerText = c;
      sel.appendChild(opt);
    });
  });

  deptSelects.forEach(sel => {
    if (!sel) return;
    const firstOpt = sel.options[0];
    sel.innerHTML = '';
    if (firstOpt) sel.appendChild(firstOpt);
    currentConfig.departments.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d;
      opt.innerText = d;
      sel.appendChild(opt);
    });
  });
}

function showScreen(screenId) {
  document.getElementById('loginScreen').classList.add('id-hidden');
  document.getElementById('dashboardScreen').classList.add('id-hidden');
  document.getElementById(screenId).classList.remove('id-hidden');
}

// Developer Account Swapping Integration (For Testing RBAC rules instantly)
function setupDeveloperSwitcher() {
  const buttons = document.querySelectorAll('.btn-dev');
  buttons.forEach(btn => {
    btn.addEventListener('click', async () => {
      const targetRole = btn.getAttribute('data-role');
      try {
        const res = await fetch(`${API_URL}/api/auth/switch-role`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role: targetRole })
        });
        const data = await res.json();
        if (data.error) {
          alert(`Error switching role: ${data.error}`);
        } else {
          // Highlight active developer button
          buttons.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          
          currentUser = data.user;
          // Refresh session and UI state
          setupDashboardUI();
          showTab('tabDashboard');
          alert(`Role switched to ${targetRole}. System permissions updated.`);
        }
      } catch (err) {
        console.error('Role switcher failed:', err);
      }
    });
  });
}

// Adjust dashboard tabs and actions according to current logged-in role
function setupDashboardUI() {
  if (!currentUser) return;

  // Set Profile info
  document.getElementById('currentUsernameText').innerText = currentUser.username;
  document.getElementById('currentUserDeptText').innerText = `${currentUser.role} | Department: ${currentUser.department || 'All'}`;

  // Welcome banner
  const bannerTitle = document.getElementById('welcomeBannerTitle');
  const bannerSubtitle = document.getElementById('welcomeBannerSubtitle');
  if (bannerTitle) bannerTitle.innerText = `Welcome back, ${currentUser.username}`;
  if (bannerSubtitle) {
    const roleBlurbs = {
      Staff: "Upload, track and manage your submitted documents below.",
      Reviewer: "Documents from every department are waiting on your call — approve or reject them from here.",
      Administrator: "Full system overview: manage users, review activity, and oversee every department.",
      Auditor: "Read-only oversight of the departments assigned to you."
    };
    bannerSubtitle.innerText = roleBlurbs[currentUser.role] || "Here's what's happening with your documents today.";
  }
  
  // Set role badge
  const roleBadge = document.getElementById('currentUserRoleBadge');
  roleBadge.innerText = currentUser.role;
  roleBadge.className = 'badge badge-role'; // reset
  if (currentUser.role === 'Administrator') roleBadge.classList.add('badge-primary');
  
  // Tab menu visibility based on RBAC permissions (FR-1.2, FR-6.4)
  const navUpload = document.getElementById('navUpload');
  const navAuditor = document.getElementById('navAuditor');
  const navArchiveRepo = document.getElementById('navArchiveRepo');
  const navSectionGovernance = document.getElementById('navSectionGovernance');
  const adminOnlyNavIds = ['navAuditLogs', 'navCompliance', 'navSecurityAccess', 'navSystemAdmin'];

  // Staff, Reviewer, Admin can upload. Auditor cannot.
  if (currentUser.role === 'Auditor') {
    navUpload.classList.add('id-hidden');
  } else {
    navUpload.classList.remove('id-hidden');
  }

  // Archive Repository shortcut: only roles that can actually see Archived
  // documents (Reviewer & Administrator, per the search route's RBAC rules).
  if (navArchiveRepo) {
    if (['Reviewer', 'Administrator'].includes(currentUser.role)) {
      navArchiveRepo.classList.remove('id-hidden');
    } else {
      navArchiveRepo.classList.add('id-hidden');
    }
  }

  // Governance & Admin section (Audit Logs, Compliance & Policies, Security &
  // Access, System Admin Panel) — visible only to Administrator.
  const isAdmin = currentUser.role === 'Administrator';
  adminOnlyNavIds.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (isAdmin) el.classList.remove('id-hidden');
    else el.classList.add('id-hidden');
  });

  // Access Requests: visible to Reviewer & Administrator (both can approve/reject)
  const navAccessRequests = document.getElementById('navAccessRequests');
  if (navAccessRequests) {
    if (['Reviewer', 'Administrator'].includes(currentUser.role)) {
      navAccessRequests.classList.remove('id-hidden');
      updateAccessRequestsBadge();
    } else {
      navAccessRequests.classList.add('id-hidden');
    }
  }

  if (navSectionGovernance) {
    if (isAdmin || currentUser.role === 'Auditor' || currentUser.role === 'Reviewer') navSectionGovernance.classList.remove('id-hidden');
    else navSectionGovernance.classList.add('id-hidden');
  }

  // Auditor Panels visible only to Auditor
  if (currentUser.role === 'Auditor') {
    navAuditor.classList.remove('id-hidden');
    loadAuditorMetadata();
  } else {
    navAuditor.classList.add('id-hidden');
  }

  // Lock department filter in search tab for non-admins (FR-5.3)
  const filterDeptSelect = document.getElementById('filterDepartment');
  if (['Administrator', 'Reviewer'].includes(currentUser.role)) {
    filterDeptSelect.disabled = false;
  } else {
    filterDeptSelect.disabled = true;
    filterDeptSelect.value = currentUser.department || '';
  }

  // Same lock for the dashboard document table's department filter
  const dashDeptSelect = document.getElementById('dashDocDepartment');
  if (dashDeptSelect) {
    if (['Administrator', 'Reviewer'].includes(currentUser.role)) {
      dashDeptSelect.disabled = false;
    } else {
      dashDeptSelect.disabled = true;
      dashDeptSelect.value = currentUser.department || '';
    }
  }

  // Pending Approvals queue visible only to Reviewers & Administrators
  const pendingApprovalsCard = document.getElementById('pendingApprovalsCard');
  if (['Reviewer', 'Administrator'].includes(currentUser.role)) {
    pendingApprovalsCard.classList.remove('id-hidden');
  } else {
    pendingApprovalsCard.classList.add('id-hidden');
  }

  // Refresh data list & Notifications
  searchDocuments();
  fetchNotifications();
  loadDashboard();
}

async function loadAuditorMetadata() {
  try {
    const res = await fetch(`${API_URL}/api/admin/users`);
    const users = await res.json();
    const currAud = users.find(u => u.username === currentUser.username);
    if (currAud) {
      document.getElementById('auditorStartText').innerText = currAud.auditor_start || 'N/A';
      document.getElementById('auditorEndText').innerText = currAud.auditor_end || 'N/A';
      document.getElementById('auditorDeptsText').innerText = currAud.auditor_departments || 'N/A';
    }
  } catch (err) {
    console.error('Failed to load auditor metadata:', err);
  }
}

// ============ DASHBOARD ============
// NOTE (bugfix): these charts used to call `new Chart(ctx, ...)` from the
// Chart.js library, but nothing in index.html actually loads Chart.js
// anymore (no <script> tag for it), and the containers are plain <div>
// elements rather than <canvas>. So `typeof Chart === 'undefined'` was
// always true and both render functions returned immediately, leaving the
// "Document Status Breakdown" and "Uploads — Last 6 Months" cards blank.
// Rewritten below as small dependency-free CSS/HTML charts so they always
// render, regardless of any external script loading.

async function loadDashboard() {
  if (!currentUser) return;
  try {
    const res = await fetch(`${API_URL}/api/dashboard/stats`);
    if (!res.ok) return;
    const data = await res.json();

    // Stat cards
    document.getElementById('statTotal').innerText = data.totals.total;
    document.getElementById('statPending').innerText = data.totals.pending;
    document.getElementById('statApproved').innerText = data.totals.approved;
    document.getElementById('statRejected').innerText = data.totals.rejected;

    renderStatusDoughnutChart(data.totals);
    renderMonthlyBarChart(data.monthly);

    // Pending approvals queue (Reviewer/Admin only)
    if (['Reviewer', 'Administrator'].includes(currentUser.role)) {
      loadPendingApprovals();
    }

    loadDashboardDocs();
  } catch (err) {
    console.error('Failed to load dashboard stats:', err);
  }
}

function renderStatusDoughnutChart(totals, containerId = 'statusDoughnutChart') {
  const container = document.getElementById(containerId);
  if (!container) return;

  const segments = [
    { label: 'Approved', value: totals.approved || 0, color: '#10b981' },
    { label: 'Pending Review', value: totals.pending || 0, color: '#f59e0b' },
    { label: 'Rejected', value: totals.rejected || 0, color: '#ef4444' },
    { label: 'Archived', value: totals.archived || 0, color: '#94a3b8' }
  ];
  const total = segments.reduce((sum, s) => sum + s.value, 0);

  if (total === 0) {
    container.innerHTML = `<div class="chart-empty-state">${icon('mailboxEmpty', 20)} No documents in scope yet.</div>`;
    return;
  }

  let cumulative = 0;
  const gradientStops = segments
    .filter(s => s.value > 0)
    .map(s => {
      const start = (cumulative / total) * 360;
      cumulative += s.value;
      const end = (cumulative / total) * 360;
      return `${s.color} ${start}deg ${end}deg`;
    })
    .join(', ');

  const legendHtml = segments.map(s => `
    <div class="chart-legend-item">
      <span class="chart-legend-swatch" style="background:${s.color}"></span>
      <span class="chart-legend-label">${s.label}</span>
      <span class="chart-legend-value">${s.value}</span>
    </div>
  `).join('');

  container.innerHTML = `
    <div class="doughnut-wrap">
      <div class="doughnut-ring" style="background: conic-gradient(${gradientStops});">
        <div class="doughnut-hole">
          <span class="doughnut-total">${total}</span>
          <small>Total</small>
        </div>
      </div>
      <div class="chart-legend">${legendHtml}</div>
    </div>
  `;
}

function renderMonthlyBarChart(monthly, containerId = 'monthlyBarChart') {
  const container = document.getElementById(containerId);
  if (!container) return;

  if (!monthly || monthly.length === 0) {
    container.innerHTML = `<div class="chart-empty-state">${icon('mailboxEmpty', 20)} No upload history yet.</div>`;
    return;
  }

  const monthTotals = monthly.map(m => (m.approved || 0) + (m.pending || 0) + (m.rejected || 0) + (m.other || 0));
  const maxVal = Math.max(1, ...monthTotals);
  const grandTotal = monthTotals.reduce((a, b) => a + b, 0);

  if (grandTotal === 0) {
    container.innerHTML = `<div class="chart-empty-state">${icon('mailboxEmpty', 20)} No uploads in the last 6 months.</div>`;
    return;
  }

  const cols = monthly.map((m, i) => {
    const total = monthTotals[i];
    const heightPct = total === 0 ? 0 : Math.max(4, (total / maxVal) * 100);
    const segs = [
      { v: m.approved || 0, color: '#10b981', label: 'Approved' },
      { v: m.pending || 0, color: '#f59e0b', label: 'Pending' },
      { v: m.rejected || 0, color: '#ef4444', label: 'Rejected' },
      { v: m.other || 0, color: '#94a3b8', label: 'Other' }
    ].filter(s => s.v > 0);

    const segHtml = segs.map(s => `<div class="bar-segment" style="flex-grow:${s.v};background:${s.color};" title="${s.label}: ${s.v}"></div>`).join('');

    return `
      <div class="bar-col">
        <span class="bar-total">${total || ''}</span>
        <div class="bar-stack" style="height:${heightPct}%;">${segHtml}</div>
        <span class="bar-label">${m.month}</span>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div class="bar-chart-wrap">
      <div class="bar-chart-cols">${cols}</div>
      <div class="chart-legend">
        <div class="chart-legend-item"><span class="chart-legend-swatch" style="background:#10b981"></span><span class="chart-legend-label">Approved</span></div>
        <div class="chart-legend-item"><span class="chart-legend-swatch" style="background:#f59e0b"></span><span class="chart-legend-label">Pending</span></div>
        <div class="chart-legend-item"><span class="chart-legend-swatch" style="background:#ef4444"></span><span class="chart-legend-label">Rejected</span></div>
      </div>
    </div>
  `;
}

// A fixed color palette used to keep pie/bar slices visually distinct and
// consistent between renders (cycles if there are more categories than colors).
const CHART_PALETTE = ['#4f46e5', '#12b76a', '#f59e0b', '#ef4444', '#8b5cf6', '#0891b2', '#db2777', '#64748b'];

function renderDepartmentPieChart(byDepartment, containerId = 'analyticsDeptPieChart') {
  const container = document.getElementById(containerId);
  if (!container) return;

  const rows = (byDepartment || []).filter(r => r.count > 0);
  const total = rows.reduce((sum, r) => sum + r.count, 0);

  if (total === 0) {
    container.innerHTML = `<div class="chart-empty-state">${icon('mailboxEmpty', 20)} No documents in scope yet.</div>`;
    return;
  }

  let cumulative = 0;
  const gradientStops = rows.map((r, i) => {
    const color = CHART_PALETTE[i % CHART_PALETTE.length];
    const start = (cumulative / total) * 360;
    cumulative += r.count;
    const end = (cumulative / total) * 360;
    return `${color} ${start}deg ${end}deg`;
  }).join(', ');

  const legendHtml = rows.map((r, i) => `
    <div class="chart-legend-item">
      <span class="chart-legend-swatch" style="background:${CHART_PALETTE[i % CHART_PALETTE.length]}"></span>
      <span class="chart-legend-label">${r.department}</span>
      <span class="chart-legend-value">${r.count}</span>
    </div>
  `).join('');

  container.innerHTML = `
    <div class="doughnut-wrap">
      <div class="doughnut-ring pie-full" style="background: conic-gradient(${gradientStops});"></div>
      <div class="chart-legend">${legendHtml}</div>
    </div>
  `;
}

function renderCategoryBarChart(byCategory, containerId = 'analyticsCategoryBarChart') {
  const container = document.getElementById(containerId);
  if (!container) return;

  const rows = (byCategory || []).filter(r => r.count > 0);
  const total = rows.reduce((sum, r) => sum + r.count, 0);

  if (total === 0) {
    container.innerHTML = `<div class="chart-empty-state">${icon('mailboxEmpty', 20)} No documents in scope yet.</div>`;
    return;
  }

  const maxVal = Math.max(...rows.map(r => r.count));

  const rowsHtml = rows.map((r, i) => {
    const widthPct = Math.max(4, (r.count / maxVal) * 100);
    const color = CHART_PALETTE[i % CHART_PALETTE.length];
    return `
      <div class="hbar-row">
        <span class="hbar-label">${r.category}</span>
        <div class="hbar-track">
          <div class="hbar-fill" style="width:${widthPct}%; background:${color};"></div>
        </div>
        <span class="hbar-value">${r.count}</span>
      </div>
    `;
  }).join('');

  container.innerHTML = `<div class="hbar-chart-wrap">${rowsHtml}</div>`;
}

async function loadAnalytics() {
  if (!currentUser) return;
  try {
    const res = await fetch(`${API_URL}/api/dashboard/stats`);
    if (!res.ok) return;
    const data = await res.json();

    renderStatusDoughnutChart(data.totals, 'analyticsDoughnutChart');
    renderMonthlyBarChart(data.monthly, 'analyticsBarChart');
    renderDepartmentPieChart(data.byDepartment, 'analyticsDeptPieChart');
    renderCategoryBarChart(data.byCategory, 'analyticsCategoryBarChart');
  } catch (err) {
    console.error('Failed to load analytics:', err);
  }
}

async function loadPendingApprovals() {
  const tbody = document.getElementById('pendingApprovalsTableBody');
  try {
    const res = await fetch(`${API_URL}/api/documents/search?status=${encodeURIComponent('Pending Review')}`);
    const docs = await res.json();

    document.getElementById('pendingApprovalsCount').innerText = docs.length;
    tbody.innerHTML = '';

    if (docs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="text-center">No documents awaiting review. ${icon('celebration', 16)}</td></tr>`;
      return;
    }

    docs.forEach(doc => {
      const tr = document.createElement('tr');
      const uploadDate = new Date(doc.upload_date).toLocaleDateString();
      tr.innerHTML = `
        <td>${doc.ref_number}</td>
        <td>${doc.title}</td>
        <td>${doc.uploaded_by}</td>
        <td>${doc.department}</td>
        <td>${uploadDate}</td>
        <td>
          <div style="display:flex; gap:0.4rem;">
            <button class="btn btn-success" style="padding:0.4rem 0.8rem; font-size:0.8rem;" onclick="approvePendingRow(${doc.id})">Approve</button>
            <button class="btn btn-danger" style="padding:0.4rem 0.8rem; font-size:0.8rem;" onclick="rejectPendingRow(${doc.id})">Reject</button>
            <button class="btn btn-secondary" style="padding:0.4rem 0.8rem; font-size:0.8rem;" onclick="openDocumentDetails(${doc.id})">View</button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Failed to load pending approvals:', err);
    tbody.innerHTML = `<tr><td colspan="6" class="text-center">Failed to load pending approvals.</td></tr>`;
  }
}

window.approvePendingRow = async function(docId) {
  const res = await fetch(`${API_URL}/api/documents/${docId}/approve`, { method: 'POST' });
  if (res.ok) {
    loadPendingApprovals();
    loadDashboard();
    searchDocuments();
  } else {
    const data = await res.json();
    alert(data.error || 'Failed to approve document.');
  }
};

window.rejectPendingRow = async function(docId) {
  const reason = prompt('Optional: provide a reason for rejecting this document (shown to the uploader).', '');
  if (reason === null) return; // user hit Cancel
  const res = await fetch(`${API_URL}/api/documents/${docId}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason })
  });
  if (res.ok) {
    loadPendingApprovals();
    loadDashboard();
    searchDocuments();
  } else {
    const data = await res.json();
    alert(data.error || 'Failed to reject document.');
  }
};

// Event Listeners Configuration
function setupEventListeners() {
  // Login Form
  document.getElementById('loginForm').addEventListener('submit', handleLogin);
  document.getElementById('verifyMfaBtn').addEventListener('click', handleMfaVerify);
  document.getElementById('logoutBtn').addEventListener('click', handleLogout);

  // Signup Form + toggle between Login/Signup views
  document.getElementById('signupForm').addEventListener('submit', handleSignup);
  document.getElementById('showSignupLink').addEventListener('click', (e) => {
    e.preventDefault();
    toggleAuthView('signup');
  });
  document.getElementById('showLoginLink').addEventListener('click', (e) => {
    e.preventDefault();
    toggleAuthView('login');
  });

  // Tab navigation
  const navItems = document.querySelectorAll('.nav-item');
  navItems.forEach(item => {
    item.addEventListener('click', () => {
      const tabId = item.getAttribute('data-tab');
      showTab(tabId, item);

      // "Archive Repository" is a Search-tab shortcut that also presets the
      // status filter to Archived and runs the search immediately.
      if (item.id === 'navArchiveRepo') {
        const statusSel = document.getElementById('filterStatus');
        if (statusSel) statusSel.value = 'Archived';
        searchDocuments();
      }

      // On mobile, the sidebar is an overlay drawer — close it after picking a page.
      closeMobileSidebar();
    });
  });

  // Mobile hamburger menu: opens/closes the sidebar as a slide-in drawer.
  const hamburgerBtn = document.getElementById('hamburgerBtn');
  const sidebarBackdrop = document.getElementById('sidebarBackdrop');
  if (hamburgerBtn) {
    hamburgerBtn.addEventListener('click', () => {
      document.getElementById('sidebarNav').classList.toggle('open');
      sidebarBackdrop.classList.toggle('active');
    });
  }
  if (sidebarBackdrop) {
    sidebarBackdrop.addEventListener('click', closeMobileSidebar);
  }

  // Search trigger buttons
  document.getElementById('searchBtn').addEventListener('click', () => searchDocuments());
  document.getElementById('searchText').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') searchDocuments();
  });
  document.getElementById('sortBy').addEventListener('change', () => searchDocuments());
  document.getElementById('sortOrder').addEventListener('change', () => searchDocuments());
  document.getElementById('exportCsvBtn').addEventListener('click', exportResultsCsv);
  document.getElementById('filterStatus').addEventListener('change', () => searchDocuments());

  const accessReqFilter = document.getElementById('accessRequestStatusFilter');
  if (accessReqFilter) accessReqFilter.addEventListener('change', () => loadAccessRequests());

  // Filter panel toggle (collapsed by default on small screens, visible on load otherwise)
  const toggleFiltersBtn = document.getElementById('toggleFiltersBtn');
  const searchFiltersGrid = document.getElementById('searchFiltersGrid');
  if (toggleFiltersBtn && searchFiltersGrid) {
    toggleFiltersBtn.addEventListener('click', () => {
      const isHidden = searchFiltersGrid.classList.toggle('id-hidden');
      toggleFiltersBtn.innerText = isHidden ? '▶ Filter' : '▼ Filter';
    });
  }

  // Dashboard "Document Control Center" table filters
  const dashDocSearch = document.getElementById('dashDocSearch');
  if (dashDocSearch) {
    dashDocSearch.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') loadDashboardDocs();
    });
  }
  const dashDocDepartment = document.getElementById('dashDocDepartment');
  if (dashDocDepartment) dashDocDepartment.addEventListener('change', () => loadDashboardDocs());
  const dashDocStatus = document.getElementById('dashDocStatus');
  if (dashDocStatus) dashDocStatus.addEventListener('change', () => loadDashboardDocs());

  // Quick filter-tabs row (All / Pending / Approved / Rejected / Archived)
  const dashDocFilterTabs = document.getElementById('dashDocFilterTabs');
  if (dashDocFilterTabs) {
    dashDocFilterTabs.querySelectorAll('.filter-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        dashDocFilterTabs.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById('dashDocStatus').value = tab.getAttribute('data-status');
        loadDashboardDocs();
      });
    });
  }

  // Drag & drop file upload widget listeners (FR-2.3)
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');

  dropZone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
      handleSelectedFile(e.target.files[0]);
    }
  });

  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });

  dropZone.addEventListener('dragleave', () => {
    dropZone.classList.remove('dragover');
  });

  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer.files.length > 0) {
      handleSelectedFile(e.dataTransfer.files[0]);
    }
  });

  document.getElementById('clearSelectedFileBtn').addEventListener('click', clearSelectedFile);

  // Real Camera Document Scanning
  document.getElementById('openCameraScanBtn').addEventListener('click', openCameraScanModal);
  document.getElementById('closeCameraModalBtn').addEventListener('click', closeCameraScanModal);
  document.getElementById('captureBtn').addEventListener('click', captureCameraPhoto);
  document.getElementById('retakeBtn').addEventListener('click', retakeCameraPhoto);
  document.getElementById('usePhotoBtn').addEventListener('click', useCameraPhoto);
  document.getElementById('cameraFallbackInput').addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
      handleSelectedFile(e.target.files[0]);
    }
    e.target.value = '';
  });

  // Workstation scan simulator (FR-2.4)
  document.getElementById('runScanBtn').addEventListener('click', triggerWorkstationScanner);

  // Page Compile Tools (FR-2.7)
  document.getElementById('compileBtn').addEventListener('click', compileScannedPagesToPdf);

  // Upload Submit form
  document.getElementById('uploadMetadataForm').addEventListener('submit', handleDocumentUploadSubmit);

  // Expiry notification dropdown toggle
  document.getElementById('notificationBellBtn').addEventListener('click', () => {
    document.getElementById('notificationDropdown').classList.toggle('id-hidden');
  });

  // Modal close buttons
  document.getElementById('closeModalBtn').addEventListener('click', () => {
    document.getElementById('previewModal').classList.add('id-hidden');
  });
  document.getElementById('closePurgeModalBtn').addEventListener('click', () => {
    document.getElementById('purgeModal').classList.add('id-hidden');
  });
  document.getElementById('closeMetadataModalBtn').addEventListener('click', () => {
    document.getElementById('editMetadataModal').classList.add('id-hidden');
  });
  document.getElementById('closeVersionModalBtn').addEventListener('click', () => {
    document.getElementById('uploadVersionModal').classList.add('id-hidden');
  });

  // Administrative overrides forms
  document.getElementById('purgeConfirmForm').addEventListener('submit', handlePermanentPurgeSubmit);
  document.getElementById('editMetadataForm').addEventListener('submit', handleMetadataOverrideSubmit);
  document.getElementById('uploadVersionForm').addEventListener('submit', handleNewVersionSubmit);

  // Admin tab forms
  document.getElementById('adminConfigForm').addEventListener('submit', handleAdminConfigSubmit);
  document.getElementById('auditorScopeForm').addEventListener('submit', handleAuditorScopeSubmit);
  document.getElementById('auditSearchInput').addEventListener('input', filterAuditLogsUI);
}

// Tab switcher controller
function closeMobileSidebar() {
  const sidebar = document.getElementById('sidebarNav');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (sidebar) sidebar.classList.remove('open');
  if (backdrop) backdrop.classList.remove('active');
}

function showTab(tabId, clickedEl) {
  const contents = document.querySelectorAll('.tab-content');
  contents.forEach(c => c.classList.add('id-hidden'));
  document.getElementById(tabId).classList.remove('id-hidden');

  const navItems = document.querySelectorAll('.nav-item');
  navItems.forEach(n => n.classList.remove('active'));

  const activeNav = clickedEl || Array.from(navItems).find(n => n.getAttribute('data-tab') === tabId);
  if (activeNav) activeNav.classList.add('active');

  // Tab-specific loads
  if (tabId === 'tabSecurityAccess' || tabId === 'tabCompliance') {
    loadAdminUsers();
  }
  if (tabId === 'tabSystemAdmin') {
    loadAdminConfigForm();
  }
  if (tabId === 'tabAuditLogs') {
    loadAuditLogs();
  }
  if (tabId === 'tabAccessRequests') {
    loadAccessRequests();
  }
  if (tabId === 'tabAnalytics') {
    loadAnalytics();
  }
  if (tabId === 'tabDashboard') {
    loadDashboard();
  }

  // Optional: scroll to a specific anchor/section within the tab (used by
  // sidebar sub-items like "Audit Logs" or "System Admin Panel" that all
  // point at the same tab but a different card within it).
  const scrollTargetId = clickedEl && clickedEl.getAttribute('data-scroll');
  if (scrollTargetId) {
    setTimeout(() => {
      const el = document.getElementById(scrollTargetId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.classList.add('anchor-flash');
        setTimeout(() => el.classList.remove('anchor-flash'), 1200);
      }
    }, 50);
  }
}

// Toggle between the Login form and the Signup form on the auth screen
function toggleAuthView(view) {
  const loginForm = document.getElementById('loginForm');
  const signupForm = document.getElementById('signupForm');
  const showSignupText = document.getElementById('showSignupLink').parentElement;
  const showLoginTextWrap = document.getElementById('showLoginTextWrap');
  const demoCreds = document.getElementById('loginFooterDemoCreds');

  if (view === 'signup') {
    loginForm.classList.add('id-hidden');
    showSignupText.classList.add('id-hidden');
    signupForm.classList.remove('id-hidden');
    showLoginTextWrap.classList.remove('id-hidden');
    if (demoCreds) demoCreds.classList.add('id-hidden');
  } else {
    loginForm.classList.remove('id-hidden');
    showSignupText.classList.remove('id-hidden');
    signupForm.classList.add('id-hidden');
    showLoginTextWrap.classList.add('id-hidden');
    if (demoCreds) demoCreds.classList.remove('id-hidden');
  }
}

async function handleSignup(e) {
  e.preventDefault();

  const username = document.getElementById('signupUsername').value.trim();
  const email = document.getElementById('signupEmail').value.trim();
  const password = document.getElementById('signupPassword').value;
  const confirmPassword = document.getElementById('signupConfirmPassword').value;
  const department = document.getElementById('signupDepartment').value;
  const role = document.getElementById('signupRole').value;

  if (password !== confirmPassword) {
    alert('Passwords do not match.');
    return;
  }

  const submitBtn = e.target.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.innerText = 'Creating account…';

  try {
    const res = await fetch(`${API_URL}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email, password, confirmPassword, department, role })
    });
    const data = await res.json();

    if (data.error) {
      alert(data.error);
    } else {
      alert(data.message);
      document.getElementById('signupForm').reset();
      toggleAuthView('login');
      document.getElementById('usernameInput').value = username;
    }
  } catch (err) {
    console.error('Signup failed:', err);
    alert('Network error while creating your account. Please try again.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.innerText = 'Create Account';
  }
}

// Authentication Logic
async function handleLogin(e) {
  e.preventDefault();
  const username = document.getElementById('usernameInput').value;
  const password = document.getElementById('passwordInput').value;

  try {
    const res = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();

    if (data.error) {
      alert(data.error);
    } else if (data.mfaRequired) {
      // Show MFA container card
      document.getElementById('mfaContainer').classList.remove('id-hidden');
      document.getElementById('mfaContainer').scrollIntoView({ behavior: 'smooth' });
      // Keep track of MFA userId
      document.getElementById('verifyMfaBtn').setAttribute('data-user-id', data.userId);
    } else {
      currentUser = data.user;
      showScreen('dashboardScreen');
      setupDashboardUI();
    }
  } catch (err) {
    console.error('Login error:', err);
    alert('Failed to connect to authentication backend.');
  }
}

async function handleMfaVerify() {
  const userId = document.getElementById('verifyMfaBtn').getAttribute('data-user-id');
  const code = document.getElementById('mfaCodeInput').value;

  try {
    const res = await fetch(`${API_URL}/api/auth/verify-mfa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, code })
    });
    const data = await res.json();
    if (data.error) {
      alert(data.error);
    } else {
      currentUser = data.user;
      showScreen('dashboardScreen');
      setupDashboardUI();
    }
  } catch (err) {
    console.error('MFA verify error:', err);
  }
}

async function handleLogout() {
  try {
    await fetch(`${API_URL}/api/auth/logout`, { method: 'POST' });
    currentUser = null;
    showScreen('loginScreen');
    document.getElementById('mfaContainer').classList.add('id-hidden');
    document.getElementById('mfaCodeInput').value = '';
    // Clear dynamic states
    clearSelectedFile();
    closeCameraScanModal();
    compiledScansQueue = [];
    renderCompilerQueue();
  } catch (err) {
    console.error('Logout error:', err);
  }
}

// Dropzone file handling
// Downscales/compresses an oversized image file client-side before it enters
// the upload pipeline. Phone cameras (especially via the native camera app
// fallback) often produce 8-15MP photos — decoding and OCR-ing those in a
// mobile browser tab is a common cause of "low memory" crashes, so anything
// above the size/dimension thresholds gets resized down to something much
// lighter first. PDFs and already-small images pass through untouched.
function compressImageFileIfNeeded(file, maxDimension = 1800, quality = 0.85) {
  return new Promise((resolve) => {
    const isImage = file.type.startsWith('image/');
    const isSmallEnough = file.size <= 2 * 1024 * 1024; // 2MB
    if (!isImage || isSmallEnough) {
      resolve(file);
      return;
    }

    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      let targetWidth = img.naturalWidth;
      let targetHeight = img.naturalHeight;

      if (targetWidth > maxDimension || targetHeight > maxDimension) {
        const scale = maxDimension / Math.max(targetWidth, targetHeight);
        targetWidth = Math.round(targetWidth * scale);
        targetHeight = Math.round(targetHeight * scale);
      }

      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      canvas.getContext('2d').drawImage(img, 0, 0, targetWidth, targetHeight);
      URL.revokeObjectURL(objectUrl);

      canvas.toBlob((blob) => {
        if (!blob) {
          resolve(file); // Fall back to the original if compression somehow fails
          return;
        }
        const compressedFile = new File(
          [blob],
          file.name.replace(/\.[^.]+$/, '') + '.jpg',
          { type: 'image/jpeg', lastModified: Date.now() }
        );
        resolve(compressedFile);
      }, 'image/jpeg', quality);
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file); // Fall back to the original if it can't be decoded here
    };

    img.src = objectUrl;
  });
}

async function handleSelectedFile(file) {
  // Compress oversized camera photos before anything else touches them.
  file = await compressImageFileIfNeeded(file);

  // Client size check prior to upload submit (FR-2.2)
  if (file.size > currentConfig.maxSize) {
    alert(`File exceeds size limit of ${(currentConfig.maxSize / (1024 * 1024)).toFixed(0)} MB.`);
    clearSelectedFile();
    return;
  }
  currentSelectedFile = file;

  // Update selected file bar elements
  document.getElementById('selectedFileName').innerText = file.name;
  document.getElementById('selectedFileSize').innerText = formatBytes(file.size);
  document.getElementById('selectedFileBar').classList.remove('id-hidden');

  // Prompt the user to manually trigger the scan, rather than firing it
  // automatically — OCR needs a decent connection to finish, and auto-firing
  // it on every file select just means repeated failures on flaky mobile
  // WiFi/hotspots. The rest of the form works fine either way.
  offerMetadataScan(file);
}

function offerMetadataScan(file) {
  const banner = document.getElementById('scanAutofillBanner');
  const summary = document.getElementById('scanAutofillSummary');
  const scanBtn = document.getElementById('scanNowBtn');
  if (!banner || !summary || !scanBtn) return;

  summary.textContent = 'Reads the document and fills in the fields below. Needs a decent connection.';
  scanBtn.classList.remove('id-hidden');
  scanBtn.disabled = false;
  scanBtn.innerHTML = `${icon('search', 14)} Scan Now`;
  banner.classList.remove('id-hidden');

  // Re-bind fresh each time so we always scan the currently-selected file
  scanBtn.onclick = () => {
    scanBtn.disabled = true;
    scanBtn.innerText = 'Scanning…';
    extractMetadataFromFile(file);
  };
}

function clearSelectedFile() {
  currentSelectedFile = null;
  document.getElementById('fileInput').value = '';
  document.getElementById('selectedFileBar').classList.add('id-hidden');

  // Clear all auto-filled fields
  const clear = ['docTitle', 'docOwner', 'docTags', 'docEffectiveDate', 'docExpiryDate'];
  clear.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  const catSel = document.getElementById('docCategory');
  if (catSel) catSel.value = '';
  const deptSel = document.getElementById('docDepartment');
  if (deptSel) deptSel.value = '';

  // Hide banner
  const banner = document.getElementById('scanAutofillBanner');
  if (banner) banner.classList.add('id-hidden');
}

// Workstation Simulator scan implementation (FR-2.4)
async function triggerWorkstationScanner() {
  const fileType = document.getElementById('scannerFileType').value;
  const template = document.getElementById('scannerTemplate').value;

  const scanBtn = document.getElementById('runScanBtn');
  if (scanBtn) { scanBtn.disabled = true; scanBtn.innerHTML = '⏳ Scanning…'; }

  try {
    const res = await fetch(`${API_URL}/api/scanner/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileType, template })
    });
    if (!res.ok) throw new Error(`Scanner error ${res.status}`);
    const scanResult = await res.json();

    // Convert base64 result back to a real File object
    const scannedFile = base64ToFile(scanResult.base64, scanResult.filename, scanResult.mimeType);

    if (fileType === 'pdf') {
      // Single PDF — set as the selected file AND run real metadata extraction on it
      currentSelectedFile = scannedFile;
      document.getElementById('selectedFileName').innerText = scannedFile.name;
      document.getElementById('selectedFileSize').innerText = formatBytes(scannedFile.size);
      document.getElementById('selectedFileBar').classList.remove('id-hidden');

      // ★ Real extraction from the actual scanned content (pdf-parse / OCR)
      await extractMetadataFromFile(scannedFile);
    } else {
      // Image pages go to the compile queue for multi-page PDF assembly (FR-2.7)
      compiledScansQueue.push(scanResult);
      renderCompilerQueue();
      // Also try to extract metadata from this scanned image page
      extractMetadataFromFile(scannedFile); // fire-and-forget
    }
  } catch (err) {
    console.error('Scanner trigger failure:', err);
    alert('Scanner failed: ' + err.message);
  } finally {
    if (scanBtn) { scanBtn.disabled = false; scanBtn.innerHTML = `${icon('printer', 14)} Trigger Scanner`; }
  }

}


// ── REAL CAMERA DOCUMENT SCAN ────────────────────────────────────────────
// Opens the device camera live in a modal, lets the user snap a photo of a
// physical document, and feeds the resulting image into the exact same
// selection/OCR pipeline used for ordinary file uploads.

let cameraStream = null;
let cameraCapturedBlob = null;

async function openCameraScanModal() {
  const modal = document.getElementById('cameraScanModal');
  const video = document.getElementById('cameraVideo');
  const img = document.getElementById('cameraCapturedImg');
  const placeholder = document.getElementById('cameraPlaceholder');
  const hint = document.getElementById('cameraHint');

  modal.classList.remove('id-hidden');
  cameraCapturedBlob = null;
  video.classList.add('id-hidden');
  img.classList.add('id-hidden');
  placeholder.classList.remove('id-hidden');
  placeholder.innerHTML = `<span class="camera-placeholder-icon">${icon('camera', 32)}</span><p>Starting camera…</p>`;
  hint.innerText = 'Position the document in frame, then capture.';
  document.getElementById('cameraActionsLive').classList.remove('id-hidden');
  document.getElementById('cameraActionsReview').classList.add('id-hidden');

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    // Browser/context doesn't support live camera video (e.g. non-HTTPS context).
    // Fall back to the native mobile camera capture input instead.
    placeholder.innerHTML = `<span class="camera-placeholder-icon">${icon('alertTriangle', 32)}</span><p>Live camera preview isn't supported here. Opening your device camera app instead…</p>`;
    document.getElementById('cameraActionsLive').classList.add('id-hidden');
    closeCameraScanModal();
    document.getElementById('cameraFallbackInput').click();
    return;
  }

  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        // Cap the requested resolution — document scans don't need 4K, and
        // uncapped native camera resolution on many phones is large enough
        // to exhaust the mobile browser's memory during capture/upload.
        width: { ideal: 1600, max: 1920 },
        height: { ideal: 1200, max: 1920 }
      },
      audio: false
    });
    video.srcObject = cameraStream;
    video.classList.remove('id-hidden');
    placeholder.classList.add('id-hidden');
  } catch (err) {
    console.error('Camera access failed:', err);
    placeholder.innerHTML = `<span class="camera-placeholder-icon">${icon('ban', 32)}</span><p>Camera access was blocked or unavailable. Please allow camera permission, or use "Browse files" instead.</p>`;
    document.getElementById('cameraActionsLive').classList.add('id-hidden');
  }
}

function stopCameraStream() {
  if (cameraStream) {
    cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
  }
}

function closeCameraScanModal() {
  stopCameraStream();
  cameraCapturedBlob = null;
  const img = document.getElementById('cameraCapturedImg');
  if (img.src) { URL.revokeObjectURL(img.src); img.src = ''; }
  document.getElementById('cameraScanModal').classList.add('id-hidden');
}

function captureCameraPhoto() {
  const video = document.getElementById('cameraVideo');
  const canvas = document.getElementById('cameraCanvas');
  const img = document.getElementById('cameraCapturedImg');

  if (!video.videoWidth) return;

  // Safety cap: even if the camera stream ignored our resolution request,
  // never draw/encode a canvas larger than this on the longer side — full
  // native camera resolution (often 3000px+) is a common cause of mobile
  // browsers hitting "low memory" errors during capture/upload.
  const MAX_DIMENSION = 1800;
  let targetWidth = video.videoWidth;
  let targetHeight = video.videoHeight;
  if (targetWidth > MAX_DIMENSION || targetHeight > MAX_DIMENSION) {
    const scale = MAX_DIMENSION / Math.max(targetWidth, targetHeight);
    targetWidth = Math.round(targetWidth * scale);
    targetHeight = Math.round(targetHeight * scale);
  }

  canvas.width = targetWidth;
  canvas.height = targetHeight;
  canvas.getContext('2d').drawImage(video, 0, 0, targetWidth, targetHeight);

  canvas.toBlob((blob) => {
    if (!blob) {
      alert('Could not capture photo. Please try again.');
      return;
    }
    cameraCapturedBlob = blob;
    img.src = URL.createObjectURL(blob);
    img.classList.remove('id-hidden');
    video.classList.add('id-hidden');
    document.getElementById('cameraHint').innerText = 'Review the capture — retake if it\'s blurry or cropped.';
    document.getElementById('cameraActionsLive').classList.add('id-hidden');
    document.getElementById('cameraActionsReview').classList.remove('id-hidden');
  }, 'image/jpeg', 0.9);
}

function retakeCameraPhoto() {
  const video = document.getElementById('cameraVideo');
  const img = document.getElementById('cameraCapturedImg');

  if (img.src) { URL.revokeObjectURL(img.src); img.src = ''; }
  img.classList.add('id-hidden');
  cameraCapturedBlob = null;

  if (cameraStream) {
    video.classList.remove('id-hidden');
  }
  document.getElementById('cameraHint').innerText = 'Position the document in frame, then capture.';
  document.getElementById('cameraActionsReview').classList.add('id-hidden');
  document.getElementById('cameraActionsLive').classList.remove('id-hidden');
}

function useCameraPhoto() {
  if (!cameraCapturedBlob) return;
  const file = new File([cameraCapturedBlob], `scan-${Date.now()}.jpg`, { type: 'image/jpeg' });
  closeCameraScanModal();
  // Reuses the exact same pipeline as picking a file from disk or the
  // workstation scanner simulator: size check, UI update, and real
  // OCR-based metadata extraction against the actual captured image.
  handleSelectedFile(file);
}


// Called after scan (uses suggestedMetadata from server) or after manual file select
// (calls extract-metadata endpoint). All fields are editable after population.

/**
 * Populate every metadata form field from an extracted data object.
 * Shows the confirmation banner so the user knows fields were auto-populated.
 */
function applyMetadataToForm(data) {
  const fieldsPopulated = [];

  function setInput(id, value) {
    if (!value) return;
    const el = document.getElementById(id);
    if (!el) return;
    el.value = value;
    flashField(el);
    fieldsPopulated.push(id);
  }

  function setSelect(id, value) {
    if (!value) return;
    const el = document.getElementById(id);
    if (!el) return;
    // Try to find an <option> whose value matches (case-insensitive)
    const options = Array.from(el.options);
    const match = options.find(o => o.value.toLowerCase() === value.toLowerCase() ||
                                    o.text.toLowerCase().includes(value.toLowerCase()));
    if (match) {
      el.value = match.value;
      flashField(el);
      fieldsPopulated.push(id);
    }
  }

  setInput('docTitle',         data.title);
  setInput('docOwner',         data.owner);
  setInput('docTags',          data.tags);
  setInput('docEffectiveDate', data.effectiveDate);
  setInput('docExpiryDate',    data.expiryDate);
  setSelect('docCategory',     data.category);
  setSelect('docDepartment',   data.department);

  // Show confirmation banner
  if (fieldsPopulated.length > 0) {
    const banner  = document.getElementById('scanAutofillBanner');
    const summary = document.getElementById('scanAutofillSummary');
    if (banner && summary) {
      const labels = {
        docTitle: 'Title', docOwner: 'Owner', docTags: 'Tags',
        docEffectiveDate: 'Effective Date', docExpiryDate: 'Expiry Date',
        docCategory: 'Category', docDepartment: 'Department'
      };
      const names = fieldsPopulated.map(f => labels[f] || f).join(', ');
      summary.textContent = `Auto-filled: ${names}. Review and submit when ready.`;
      banner.classList.remove('id-hidden');
    }
  }
}

/**
 * Send the actual file to /api/documents/extract-metadata.
 * The server runs real pdf-parse or Tesseract OCR on the uploaded bytes,
 * then returns extracted metadata which is applied to the form.
 */
async function extractMetadataFromFile(file, isRetry = false) {
  const banner  = document.getElementById('scanAutofillBanner');
  const summary = document.getElementById('scanAutofillSummary');
  const scanBtn = document.getElementById('scanNowBtn');

  // Large files (mainly PDFs, which aren't compressed the way camera photos
  // are) are the main cause of "Failed to fetch" on mobile — the upload
  // itself doesn't finish before a flaky WiFi connection drops it. Skip the
  // attempt entirely above a safe threshold rather than let the user sit
  // through a failure.
  const LARGE_FILE_THRESHOLD = 8 * 1024 * 1024; // 8MB
  if (!isRetry && file.size > LARGE_FILE_THRESHOLD) {
    if (banner && summary) {
      summary.textContent = `ℹ️ This file is large (${formatBytes(file.size)}) — auto-scan skipped to avoid upload issues on mobile. Please fill in the fields manually below.`;
      banner.classList.remove('id-hidden');
    }
    if (scanBtn) scanBtn.classList.add('id-hidden');
    return;
  }

  if (banner && summary) {
    summary.textContent = `⏳ Analyzing document "${file.name}"… (scans can take up to 30s)`;
    banner.classList.remove('id-hidden');
  }

  const formData = new FormData();
  formData.append('file', file);

  // OCR on a photo can genuinely take a while server-side — give it a
  // generous timeout instead of letting the browser/network silently drop
  // the connection with a generic "failed to fetch".
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45000);

  try {
    const res = await fetch(`${API_URL}/api/documents/extract-metadata`, {
      method: 'POST',
      body: formData,
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || res.statusText);
    }
    const data = await res.json();

    // Log the raw extracted text so you can verify the OCR/PDF output in console
    if (data.extractedTextSnippet) {
      console.log('[extract] Extracted text snippet:', data.extractedTextSnippet);
    }

    applyMetadataToForm(data);
    if (scanBtn) scanBtn.classList.add('id-hidden'); // Done — no need to scan again
    if (summary) summary.innerHTML = `${icon('check', 14)} Fields auto-filled below. Please double-check before submitting.`;
  } catch (err) {
    clearTimeout(timeoutId);
    console.error('Failed to auto-extract metadata:', err);

    const isTimeout = err.name === 'AbortError';
    // "Failed to fetch" / "NetworkError" = the connection itself dropped
    // mid-request (very common on flaky mobile WiFi) — worth one silent
    // automatic retry before bothering the user about it.
    const isNetworkDrop = !isTimeout && (err.message.includes('Failed to fetch') || err.message.includes('NetworkError'));

    if (isNetworkDrop && !isRetry) {
      console.warn('[extract] Network dropped mid-request — retrying once...');
      if (summary) summary.innerHTML = `${icon('refresh', 14)} Connection dropped — retrying…`;
      setTimeout(() => extractMetadataFromFile(file, true), 1500);
      return;
    }

    if (summary) {
      if (isTimeout) {
        summary.innerHTML = `${icon('alertTriangle', 14)} Auto-scan timed out — please fill in the fields manually below.`;
      } else if (isNetworkDrop) {
        summary.innerHTML = `${icon('alertTriangle', 14)} Connection dropped again. Your WiFi/hotspot may be too unstable for scanning right now — you can try "Scan Now" again, or just fill in the fields manually below.`;
      } else {
        summary.innerHTML = `${icon('alertTriangle', 14)} Could not extract metadata: ${err.message}`;
      }
    }
    // Re-enable the button so the user can deliberately try again themselves
    if (scanBtn) {
      scanBtn.disabled = false;
      scanBtn.innerHTML = `${icon('search', 14)} Try Again`;
      scanBtn.classList.remove('id-hidden');
    }
  }
}


function flashField(element) {
  element.classList.remove('autofill-glow');
  // Force reflow so the animation restarts if already applied
  void element.offsetWidth;
  element.classList.add('autofill-glow');
  element.addEventListener('animationend', () => element.classList.remove('autofill-glow'), { once: true });
}

// Page compiler render
function renderCompilerQueue() {
  const queueSec = document.getElementById('compileQueueSection');
  const list = document.getElementById('compileList');
  
  if (compiledScansQueue.length === 0) {
    queueSec.classList.add('id-hidden');
    return;
  }

  queueSec.classList.remove('id-hidden');
  list.innerHTML = '';

  compiledScansQueue.forEach((item, idx) => {
    const li = document.createElement('li');
    li.className = 'compile-item';
    li.innerHTML = `
      <span>${icon('fileText', 14)} Page ${idx + 1} (${item.filename} - ${formatBytes(item.size)})</span>
      <button class="btn btn-icon" onclick="removeCompiledPage(${idx})">${icon('x', 12)}</button>
    `;
    list.appendChild(li);
  });
}

window.removeCompiledPage = function(idx) {
  compiledScansQueue.splice(idx, 1);
  renderCompilerQueue();
};

// Combine multiple base64 files into single PDF (FR-2.7 client side compilation)
async function compileScannedPagesToPdf() {
  if (compiledScansQueue.length === 0) return;

  try {
    const res = await fetch(`${API_URL}/api/documents/combine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: compiledScansQueue })
    });
    const compileResult = await res.json();
    
    const combinedFile = base64ToFile(compileResult.base64, compileResult.filename, compileResult.mimeType);
    handleSelectedFile(combinedFile);

    // Empty compiled queue
    compiledScansQueue = [];
    renderCompilerQueue();
    alert('Scanned pages combined into a single multi-page PDF document.');
  } catch (err) {
    console.error('PDF compilation failed:', err);
  }
}

// Document Upload Form Submit with custom progress animation (FR-2.8)
async function handleDocumentUploadSubmit(e) {
  e.preventDefault();

  if (!currentSelectedFile) {
    alert('Please select or scan a file first.');
    return;
  }

  const formData = new FormData();
  formData.append('file', currentSelectedFile);
  formData.append('title', document.getElementById('docTitle').value);
  formData.append('category', document.getElementById('docCategory').value);
  formData.append('department', document.getElementById('docDepartment').value);
  formData.append('owner', document.getElementById('docOwner').value);
  formData.append('effectiveDate', document.getElementById('docEffectiveDate').value);
  formData.append('expiryDate', document.getElementById('docExpiryDate').value);
  formData.append('tags', document.getElementById('docTags').value);

  // Show upload progress simulation bar (FR-2.8)
  const progressContainer = document.getElementById('uploadProgressContainer');
  const progressBar = document.getElementById('uploadProgressBar');
  const progressText = document.getElementById('uploadProgressText');

  progressContainer.classList.remove('id-hidden');
  progressBar.style.width = '0%';
  progressText.innerText = 'Uploading 0%...';

  // Smoothly increment to 100% to simulate progress
  let progress = 0;
  const interval = setInterval(() => {
    progress += Math.floor(Math.random() * 20) + 10;
    if (progress >= 95) {
      progress = 95;
      clearInterval(interval);
    }
    progressBar.style.width = `${progress}%`;
    progressText.innerText = `Uploading ${progress}%...`;
  }, 100);

  await submitDocumentUpload(formData, progressContainer, progressBar, progressText, interval);
}

async function submitDocumentUpload(formData, progressContainer, progressBar, progressText, interval, isRetry = false) {
  // Give the upload a generous timeout too — encryption + malware-scan on a
  // large mobile photo can take a little while on a slow LAN connection.
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);

  try {
    const res = await fetch(`${API_URL}/api/documents/upload`, {
      method: 'POST',
      body: formData,
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    clearInterval(interval);
    const data = await res.json();

    if (data.error) {
      progressBar.style.width = '0%';
      progressText.innerText = 'Upload failed.';
      alert(data.error);
    } else {
      progressBar.style.width = '100%';
      progressText.innerText = 'Upload complete!';
      setTimeout(() => {
        progressContainer.classList.add('id-hidden');
        alert(`Document persisted successfully!\nUnique Reference Number: ${data.refNumber}`);
        clearSelectedFile();
        document.getElementById('uploadMetadataForm').reset();
        searchDocuments();
      }, 500);
    }
  } catch (err) {
    clearTimeout(timeoutId);
    console.error('Upload request failed:', err);

    const isTimeout = err.name === 'AbortError';
    const isNetworkDrop = !isTimeout && (err.message.includes('Failed to fetch') || err.message.includes('NetworkError'));

    // Connection hiccups on mobile WiFi are common and often transient —
    // worth one silent automatic retry before bothering the user.
    if (isNetworkDrop && !isRetry) {
      console.warn('[upload] Network dropped mid-request — retrying once...');
      progressText.innerText = 'Connection dropped — retrying…';
      setTimeout(() => {
        submitDocumentUpload(formData, progressContainer, progressBar, progressText, interval, true);
      }, 1500);
      return;
    }

    clearInterval(interval);
    progressContainer.classList.add('id-hidden');
    if (isTimeout) {
      alert('Upload timed out. Your WiFi connection to the server may be slow or unstable — please try again, ideally on a stronger signal.');
    } else if (isNetworkDrop) {
      alert('Connection to the server dropped while uploading. Make sure your phone stays on the same WiFi and the screen doesn\'t lock during upload, then try again.');
    } else {
      alert('Network error submitting document record. Please check that the server is still running (look at the terminal on your PC) and that your phone is still on the same WiFi network.');
    }
  }
}

// Search queries
async function searchDocuments() {
  const query = document.getElementById('searchText').value;
  const category = document.getElementById('filterCategory').value;
  const department = document.getElementById('filterDepartment').value;
  const status = document.getElementById('filterStatus').value;
  const tags = document.getElementById('filterTags').value;
  const uploadStart = document.getElementById('filterUploadStart').value;
  const uploadEnd = document.getElementById('filterUploadEnd').value;
  const effStart = document.getElementById('filterEffStart').value;
  const effEnd = document.getElementById('filterEffEnd').value;
  
  const sortBy = document.getElementById('sortBy').value;
  const sortOrder = document.getElementById('sortOrder').value;

  const urlParams = new URLSearchParams({
    query, category, department, status, tags, uploadStart, uploadEnd, effStart, effEnd, sortBy, sortOrder
  });

  const res = await fetch(`${API_URL}/api/documents/search?${urlParams}`);
  const docs = await res.json();

  document.getElementById('resultsCount').innerText = docs.length;

  const tableBody = document.getElementById('resultsTableBody');
  tableBody.innerHTML = '';

  if (docs.length === 0) {
    tableBody.innerHTML = `<tr><td colspan="10" class="text-center">No documents found matching search criteria.</td></tr>`;
    return;
  }

  docs.forEach(doc => {
    const row = document.createElement('tr');
    
    // Format dates
    const upDate = doc.upload_date ? new Date(doc.upload_date).toLocaleDateString() : '-';
    const effDate = doc.effective_date ? new Date(doc.effective_date).toLocaleDateString() : '-';
    const expDate = doc.expiry_date ? new Date(doc.expiry_date).toLocaleDateString() : '-';

    // Status badge (shared helper keeps icon/coloring consistent app-wide)
    const statusBadge = statusBadgeHtml(doc.status);
    if (doc.status === 'Superseded') statusClass = 'badge-superseded';

    const actionCell = doc.hasAccess === false
      ? `<button class="btn btn-outline" style="padding: 0.25rem 0.5rem; font-size: 0.8rem;" onclick="requestDocumentAccess(${doc.id}, '${doc.title.replace(/'/g, "\\'")}')">${icon('lock', 12)} Request Access</button>`
      : `<button class="btn btn-secondary btn-outline" style="padding: 0.25rem 0.5rem; font-size: 0.8rem;" onclick="openDocumentDetails(${doc.id})">Inspect</button>`;

    row.innerHTML = `
      <td class="text-bold">${doc.ref_number}</td>
      <td class="text-bold">${doc.title}</td>
      <td>${doc.category}</td>
      <td>${doc.owner}</td>
      <td>${doc.department}</td>
      <td>${upDate}</td>
      <td>${effDate}</td>
      <td>${expDate}</td>
      <td>${statusBadge}</td>
      <td>${actionCell}</td>
    `;
    tableBody.appendChild(row);
  });
}

// Export search results metadata directly as CSV (FR-5.6)
async function exportResultsCsv() {
  const query = document.getElementById('searchText').value;
  const category = document.getElementById('filterCategory').value;
  const department = document.getElementById('filterDepartment').value;
  const status = document.getElementById('filterStatus').value;
  const tags = document.getElementById('filterTags').value;
  const uploadStart = document.getElementById('filterUploadStart').value;
  const uploadEnd = document.getElementById('filterUploadEnd').value;
  const effStart = document.getElementById('filterEffStart').value;
  const effEnd = document.getElementById('filterEffEnd').value;
  const sortBy = document.getElementById('sortBy').value;
  const sortOrder = document.getElementById('sortOrder').value;

  const urlParams = new URLSearchParams({
    query, category, department, status, tags, uploadStart, uploadEnd, effStart, effEnd, sortBy, sortOrder
  });

  const res = await fetch(`${API_URL}/api/documents/search?${urlParams}`);
  const docs = await res.json();

  if (docs.length === 0) {
    alert('No search metadata results available to export.');
    return;
  }

  // Create CSV String
  const headers = ['Reference Number', 'Title', 'Category', 'Owner', 'Department', 'Upload Date', 'Effective Date', 'Expiry Date', 'Status', 'Uploaded By'];
  let csvContent = headers.join(',') + '\n';

  docs.forEach(d => {
    const row = [
      `"${d.ref_number}"`,
      `"${d.title.replace(/"/g, '""')}"`,
      `"${d.category}"`,
      `"${d.owner.replace(/"/g, '""')}"`,
      `"${d.department}"`,
      `"${d.upload_date}"`,
      `"${d.effective_date || ''}"`,
      `"${d.expiry_date || ''}"`,
      `"${d.status}"`,
      `"${d.uploaded_by}"`
    ];
    csvContent += row.join(',') + '\n';
  });

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `edmrs_export_${Date.now()}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ── Dashboard "Document Control Center" table (all documents in scope,
// with quick search/filter and inline View/Approve/Reject actions) ──────────
async function loadDashboardDocs() {
  const tbody = document.getElementById('dashboardDocsTableBody');
  if (!tbody || !currentUser) return;

  const query = document.getElementById('dashDocSearch').value;
  const department = document.getElementById('dashDocDepartment').value;
  const status = document.getElementById('dashDocStatus').value;

  const urlParams = new URLSearchParams({ query, department, status });

  try {
    const res = await fetch(`${API_URL}/api/documents/search?${urlParams}`);
    const docs = await res.json();

    tbody.innerHTML = '';

    if (!Array.isArray(docs) || docs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center">No documents found.</td></tr>`;
      return;
    }

    docs.forEach(doc => {
      const tr = document.createElement('tr');
      const uploadDate = doc.upload_date ? new Date(doc.upload_date).toLocaleDateString() : '-';

      const statusBadge = statusBadgeHtml(doc.status);

      const canAct = ['Reviewer', 'Administrator'].includes(currentUser.role) && doc.status === 'Pending Review';
      const actionButtons = canAct
        ? `<button class="btn btn-success" style="padding:0.35rem 0.7rem; font-size:0.78rem;" onclick="approvePendingRow(${doc.id})">${icon('check', 12)} Approve</button>
           <button class="btn btn-danger" style="padding:0.35rem 0.7rem; font-size:0.78rem;" onclick="rejectPendingRow(${doc.id})">${icon('x', 12)} Reject</button>`
        : `<span class="text-muted" style="font-size:0.8rem;">—</span>`;

      const viewButton = doc.hasAccess === false
        ? `<button class="btn btn-outline" style="padding:0.35rem 0.7rem; font-size:0.78rem;" onclick="requestDocumentAccess(${doc.id}, '${doc.title.replace(/'/g, "\\'")}')">${icon('lock', 12)} Request</button>`
        : `<button class="btn btn-outline" style="padding:0.35rem 0.7rem; font-size:0.78rem;" onclick="openDocumentDetails(${doc.id})">${icon('eye', 12)} View</button>`;

      tr.innerHTML = `
        <td class="text-bold">${doc.title}</td>
        <td>${doc.department}</td>
        <td>${doc.category}</td>
        <td>${statusBadge}</td>
        <td>${uploadDate}</td>
        <td>${viewButton}</td>
        <td><div style="display:flex; gap:0.4rem;">${actionButtons}</div></td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Failed to load dashboard documents:', err);
    tbody.innerHTML = `<tr><td colspan="7" class="text-center">Failed to load documents.</td></tr>`;
  }
}

async function exportDashboardDocsCsv() {
  const query = document.getElementById('dashDocSearch').value;
  const department = document.getElementById('dashDocDepartment').value;
  const status = document.getElementById('dashDocStatus').value;
  const urlParams = new URLSearchParams({ query, department, status });

  const res = await fetch(`${API_URL}/api/documents/search?${urlParams}`);
  const docs = await res.json();

  if (!Array.isArray(docs) || docs.length === 0) {
    alert('No documents available to export.');
    return;
  }

  const headers = ['Reference Number', 'Title', 'Category', 'Owner', 'Department', 'Upload Date', 'Status', 'Uploaded By'];
  let csvContent = headers.join(',') + '\n';

  docs.forEach(d => {
    const row = [
      `"${d.ref_number}"`,
      `"${(d.title || '').replace(/"/g, '""')}"`,
      `"${d.category}"`,
      `"${(d.owner || '').replace(/"/g, '""')}"`,
      `"${d.department}"`,
      `"${d.upload_date}"`,
      `"${d.status}"`,
      `"${d.uploaded_by}"`
    ];
    csvContent += row.join(',') + '\n';
  });

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `edmrs_dashboard_docs_${Date.now()}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// Inspect details / open preview modal
let currentModalDocId = null;

async function openDocumentDetails(docId) {
  currentModalDocId = docId;
  
  // Get doc metadata details
  const resSearch = await fetch(`${API_URL}/api/documents/search`);
  const docs = await resSearch.json();
  const doc = docs.find(d => d.id === docId);
  if (!doc) return;

  // Show titles
  document.getElementById('modalDocTitle').innerText = doc.title;
  document.getElementById('modalDocRef').innerText = doc.ref_number;
  
  // Status Badge in modal
  const statusBadge = document.getElementById('modalDocStatusBadge');
  statusBadge.innerText = doc.status;
  statusBadge.className = 'badge';
  if (doc.status === 'Approved') statusBadge.classList.add('badge-approved');
  else if (doc.status === 'Pending Review') statusBadge.classList.add('badge-pending');
  else if (doc.status === 'Rejected') statusBadge.classList.add('badge-rejected');
  else if (doc.status === 'Archived') statusBadge.classList.add('badge-archived');
  else if (doc.status === 'Superseded') statusBadge.classList.add('badge-superseded');

  // Show rejection reason banner, if applicable
  const existingReasonBanner = document.getElementById('modalRejectionReasonBanner');
  if (existingReasonBanner) existingReasonBanner.remove();
  if (doc.status === 'Rejected' && doc.rejection_reason) {
    const banner = document.createElement('div');
    banner.id = 'modalRejectionReasonBanner';
    banner.className = 'alert danger';
    banner.style.marginTop = '0.75rem';
    banner.innerText = `Rejection reason: ${doc.rejection_reason}`;
    statusBadge.insertAdjacentElement('afterend', banner);
  }

  // Load versions
  const resVersions = await fetch(`${API_URL}/api/documents/${docId}/versions`);
  const versions = await resVersions.json();
  
  // Populate latest version checksum
  const latestVer = versions.find(v => v.version_number === Math.max(...versions.map(x => x.version_number)));
  document.getElementById('modalDocChecksum').innerText = latestVer ? latestVer.checksum : '-';
  
  const timeline = document.getElementById('modalVersionList');
  timeline.innerHTML = '';

  versions.forEach((ver, idx) => {
    const li = document.createElement('li');
    if (idx === 0) li.className = 'active-version';
    
    const verDate = new Date(ver.upload_date).toLocaleString();
    li.innerHTML = `
      <div class="version-node-title">
        <span>Version ${ver.version_number} (${ver.status})</span>
        <span class="version-download-link" onclick="downloadVersion(${docId}, ${ver.id})">Download</span>
      </div>
      <div class="version-node-details">
        <span>Uploaded by ${ver.uploaded_by}</span>
        <span>${verDate} | ${formatBytes(ver.file_size)}</span>
      </div>
    `;
    timeline.appendChild(li);
  });

  // Render preview inline inside preview box (FR-5.5 preview without download)
  const previewBox = document.getElementById('previewRenderBox');
  previewBox.innerHTML = 'Loading document preview...';

  if (latestVer) {
    const viewUrl = `${API_URL}/api/documents/${docId}/versions/${latestVer.id}/view`;
    
    // Check checksum integrity alert simulation (FR-4.3)
    if (latestVer.checksum === 'TAMPERED') {
      previewBox.innerHTML = `<div class="alert danger">Integrity Warning: File checksum mismatch. Access Blocked!</div>`;
    } else if (latestVer.mime_type.startsWith('image/')) {
      previewBox.innerHTML = `<img src="${viewUrl}" class="preview-file-img" alt="Scanned file preview">`;
    } else if (latestVer.mime_type === 'application/pdf') {
      // Native PDF viewing in-browser
      previewBox.innerHTML = `<iframe src="${viewUrl}" style="width:100%; height:100%; border:none;"></iframe>`;
    } else {
      // Plain text files preview
      try {
        const textRes = await fetch(viewUrl);
        const text = await textRes.text();
        // Check for checksum warning
        if (textRes.status === 500) {
          previewBox.innerHTML = `<div class="alert danger" style="padding:1rem;">${icon('alertTriangle', 14)} Checksum Error: ${text}</div>`;
        } else {
          previewBox.innerHTML = `<div class="preview-text-doc">${text}</div>`;
        }
      } catch (err) {
        previewBox.innerHTML = 'Preview rendering failed.';
      }
    }
  }

  // Setup workflows based on roles (RBAC)
  const actionsDiv = document.getElementById('modalActionsDiv');
  actionsDiv.innerHTML = '';

  // 1. Approvals & Rejections (Reviewers & Admins, only for Pending Review)
  if (['Reviewer', 'Administrator'].includes(currentUser.role) && doc.status === 'Pending Review') {
    actionsDiv.innerHTML += `
      <div style="display:flex; gap:0.5rem;">
        <button class="btn btn-success" style="flex:1" onclick="approveDocument(${docId})">Approve Document</button>
        <button class="btn btn-danger" style="flex:1" onclick="rejectDocument(${docId})">Reject Document</button>
      </div>
    `;
  }

  // 2. Metadata Correction (All except Auditor, department checks enforced on server)
  if (currentUser.role !== 'Auditor') {
    actionsDiv.innerHTML += `<button class="btn btn-secondary" onclick="openMetadataOverrideModal(${JSON.stringify(doc).replace(/"/g, '&quot;')})">${icon('edit', 12)} Override Metadata</button>`;
    actionsDiv.innerHTML += `<button class="btn btn-accent" onclick="openVersionUploadModal(${docId})">${icon('upload', 12)} Upload New Version</button>`;
  }

  // 3. Deletions workflows
  // Soft-delete
  if (currentUser.role !== 'Auditor' && doc.status !== 'Archived') {
    actionsDiv.innerHTML += `<button class="btn btn-outline-danger" onclick="archiveDocument(${docId})">${icon('trash', 12)} Archive (Soft Delete)</button>`;
  }
  // Restore (Reviewers & Admins only)
  if (['Reviewer', 'Administrator'].includes(currentUser.role) && doc.status === 'Archived') {
    actionsDiv.innerHTML += `<button class="btn btn-success" onclick="restoreDocument(${docId})">${icon('refresh', 12)} Restore soft-deleted file</button>`;
  }
  // Hard Deletion (Admin only)
  if (currentUser.role === 'Administrator') {
    actionsDiv.innerHTML += `<button class="btn btn-danger" onclick="openPurgeConfirmationModal(${docId}, '${doc.ref_number}')">${icon('alertTriangle', 12)} Permanent Purge</button>`;
    // Simulated Tampering tool for demonstration of checksum alert
    actionsDiv.innerHTML += `<button class="btn btn-secondary" style="border:1px dashed var(--color-danger); color:var(--color-danger);" onclick="simulateTamper(${docId})">${icon('bug', 12)} Simulate File Corruption</button>`;
  }

  // Open modal
  document.getElementById('previewModal').classList.remove('id-hidden');
}

// Download helpers
window.downloadVersion = function(docId, verId) {
  window.open(`${API_URL}/api/documents/${docId}/versions/${verId}/view?download=true`, '_blank');
};

// Document status transitions
window.approveDocument = async function(docId) {
  const res = await fetch(`${API_URL}/api/documents/${docId}/approve`, { method: 'POST' });
  if (res.ok) {
    alert('Document approved successfully.');
    document.getElementById('previewModal').classList.add('id-hidden');
    searchDocuments();
    loadDashboard();
  }
};

window.rejectDocument = async function(docId) {
  const reason = prompt('Optional: provide a reason for rejecting this document (shown to the uploader).', '');
  if (reason === null) return; // user hit Cancel
  const res = await fetch(`${API_URL}/api/documents/${docId}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason })
  });
  if (res.ok) {
    alert('Document status updated to Rejected.');
    document.getElementById('previewModal').classList.add('id-hidden');
    searchDocuments();
    loadDashboard();
  }
};

window.archiveDocument = async function(docId) {
  if (!confirm('Are you sure you want to soft-delete (Archive) this document record? It will be hidden from standard search results.')) return;
  const res = await fetch(`${API_URL}/api/documents/${docId}/archive`, { method: 'POST' });
  if (res.ok) {
    alert('Document archived successfully.');
    document.getElementById('previewModal').classList.add('id-hidden');
    searchDocuments();
  }
};

window.restoreDocument = async function(docId) {
  const res = await fetch(`${API_URL}/api/documents/${docId}/restore`, { method: 'POST' });
  if (res.ok) {
    alert('Document restored back to active state.');
    document.getElementById('previewModal').classList.add('id-hidden');
    searchDocuments();
  }
};

window.simulateTamper = async function(docId) {
  if (!confirm('Simulate physical database file corruption? This edits file bytes directly, making checksum validation trigger integrity errors on next preview.')) return;
  const res = await fetch(`${API_URL}/api/documents/${docId}/tamper`, { method: 'POST' });
  const data = await res.json();
  if (data.success) {
    alert(data.message);
    document.getElementById('previewModal').classList.add('id-hidden');
    searchDocuments();
  }
};

// Hard deletion (compliance purge)
window.openPurgeConfirmationModal = function(docId, refNum) {
  document.getElementById('purgeRefText').innerText = refNum;
  document.getElementById('purgeConfirmForm').setAttribute('data-doc-id', docId);
  document.getElementById('purgeReasonInput').value = '';
  document.getElementById('purgeModal').classList.remove('id-hidden');
};

async function handlePermanentPurgeSubmit(e) {
  e.preventDefault();
  const docId = e.target.getAttribute('data-doc-id');
  const reason = document.getElementById('purgeReasonInput').value;

  try {
    const res = await fetch(`${API_URL}/api/documents/${docId}/purge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    });
    const data = await res.json();

    if (data.error) {
      alert(data.error);
    } else {
      alert('Document permanently purged from database and file systems.');
      document.getElementById('purgeModal').classList.add('id-hidden');
      document.getElementById('previewModal').classList.add('id-hidden');
      searchDocuments();
    }
  } catch (err) {
    console.error('Purge error:', err);
  }
}

// Metadata Correction modal
window.openMetadataOverrideModal = function(doc) {
  document.getElementById('editMetaDocId').value = doc.id;
  document.getElementById('editMetaTitle').value = doc.title;
  document.getElementById('editMetaCategory').value = doc.category;
  document.getElementById('editMetaDepartment').value = doc.department;
  document.getElementById('editMetaOwner').value = doc.owner;
  document.getElementById('editMetaEff').value = doc.effective_date ? doc.effective_date.split('T')[0] : '';
  document.getElementById('editMetaExp').value = doc.expiry_date ? doc.expiry_date.split('T')[0] : '';
  document.getElementById('editMetaTags').value = doc.tags || '';

  document.getElementById('editMetadataModal').classList.remove('id-hidden');
};

async function handleMetadataOverrideSubmit(e) {
  e.preventDefault();
  const docId = document.getElementById('editMetaDocId').value;
  const title = document.getElementById('editMetaTitle').value;
  const category = document.getElementById('editMetaCategory').value;
  const department = document.getElementById('editMetaDepartment').value;
  const owner = document.getElementById('editMetaOwner').value;
  const effectiveDate = document.getElementById('editMetaEff').value;
  const expiryDate = document.getElementById('editMetaExp').value;
  const tags = document.getElementById('editMetaTags').value;

  const res = await fetch(`${API_URL}/api/documents/${docId}/metadata`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, category, department, owner, effectiveDate, expiryDate, tags })
  });
  
  if (res.ok) {
    alert('Metadata overridden successfully.');
    document.getElementById('editMetadataModal').classList.add('id-hidden');
    document.getElementById('previewModal').classList.add('id-hidden');
    searchDocuments();
  } else {
    const data = await res.json();
    alert(data.error || 'Failed to update metadata.');
  }
}

// Upload Version Modal
window.openVersionUploadModal = function(docId) {
  document.getElementById('versionDocId').value = docId;
  document.getElementById('versionFileInput').value = '';
  document.getElementById('uploadVersionModal').classList.remove('id-hidden');
};

async function handleNewVersionSubmit(e) {
  e.preventDefault();
  const docId = document.getElementById('versionDocId').value;
  const fileInput = document.getElementById('versionFileInput');

  if (fileInput.files.length === 0) return;

  const formData = new FormData();
  formData.append('file', fileInput.files[0]);

  try {
    const res = await fetch(`${API_URL}/api/documents/${docId}/version`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();

    if (data.error) {
      alert(data.error);
    } else {
      alert(`Replacement version ${data.version} uploaded successfully!`);
      document.getElementById('uploadVersionModal').classList.add('id-hidden');
      document.getElementById('previewModal').classList.add('id-hidden');
      searchDocuments();
    }
  } catch (err) {
    console.error('Version upload error:', err);
  }
}

// Notifications Panel: Expiry Alerts (FR-3.4) + Review Outcome Alerts (Approved/Rejected)
async function fetchNotifications() {
  try {
    const wantsPendingAlerts = currentUser && ['Reviewer', 'Administrator'].includes(currentUser.role);

    const [expiryRes, reviewRes, pendingRes] = await Promise.all([
      fetch(`${API_URL}/api/notifications/expiry`),
      fetch(`${API_URL}/api/notifications/review-status`),
      wantsPendingAlerts ? fetch(`${API_URL}/api/notifications/pending-review`) : Promise.resolve(null)
    ]);
    const expiryAlerts = await expiryRes.json();
    const reviewAlerts = reviewRes.ok ? await reviewRes.json() : [];
    const pendingAlerts = (pendingRes && pendingRes.ok) ? await pendingRes.json() : [];

    const alerts = [...pendingAlerts, ...reviewAlerts, ...expiryAlerts];

    const bellCount = document.getElementById('notificationCount');
    const bellList = document.getElementById('notificationList');

    if (alerts.length > 0) {
      bellCount.innerText = alerts.length;
      bellCount.classList.remove('id-hidden');
      
      bellList.innerHTML = '';
      alerts.forEach(a => {
        const item = document.createElement('div');
        item.className = `notification-item ${a.type}`;
        item.innerHTML = `
          <strong>${a.title}</strong>
          <p>${a.message}</p>
        `;
        item.addEventListener('click', () => {
          document.getElementById('notificationDropdown').classList.add('id-hidden');
          openDocumentDetails(a.docId);
        });
        bellList.appendChild(item);
      });
    } else {
      bellCount.classList.add('id-hidden');
      bellList.innerHTML = `<div class="no-notifications">No new notifications.</div>`;
    }
  } catch (err) {
    console.error('Failed to load notifications:', err);
  }
}

// ADMINISTRATIVE OPERATIONS (ADMIN PANEL)

async function loadAdminUsers() {
  try {
    const res = await fetch(`${API_URL}/api/admin/users`);
    const users = await res.json();
    
    // User Permissions Grid
    const tbody = document.getElementById('adminUserTableBody');
    tbody.innerHTML = '';

    // Auditor configuration dropdown seed
    const auditorSelect = document.getElementById('auditorUserSelect');
    auditorSelect.innerHTML = '';

    users.forEach(u => {
      // Grid Row
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="text-bold">${avatarHtml(u.username)}${u.username}</td>
        <td>${u.email}</td>
        <td>
          <select id="userRoleSelect_${u.id}">
            <option value="Staff" ${u.role === 'Staff' ? 'selected' : ''}>Staff</option>
            <option value="Reviewer" ${u.role === 'Reviewer' ? 'selected' : ''}>Reviewer</option>
            <option value="Administrator" ${u.role === 'Administrator' ? 'selected' : ''}>Administrator</option>
            <option value="Auditor" ${u.role === 'Auditor' ? 'selected' : ''}>Auditor</option>
          </select>
        </td>
        <td>
          <select id="userDeptSelect_${u.id}">
            ${currentConfig.departments.map(d => `<option value="${d}" ${u.department === d ? 'selected' : ''}>${d}</option>`).join('')}
            <option value="IT" ${u.department === 'IT' ? 'selected' : ''}>IT</option>
          </select>
        </td>
        <td>
          <select id="userStatusSelect_${u.id}">
            <option value="Active" ${u.status === 'Active' ? 'selected' : ''}>Active</option>
            <option value="Suspended" ${u.status === 'Suspended' ? 'selected' : ''}>Suspended</option>
          </select>
        </td>
        <td>
          <button class="btn btn-accent" style="padding: 0.25rem 0.5rem; font-size: 0.8rem;" onclick="saveUserPermissions(${u.id})">Save</button>
          <button class="btn btn-outline" style="padding: 0.25rem 0.5rem; font-size: 0.8rem;" onclick="resetUserPassword(${u.id}, '${u.username}')">${icon('key', 12)} Reset Password</button>
        </td>
      `;
      tbody.appendChild(tr);

      // Add to Auditor options
      if (u.role === 'Auditor') {
        const opt = document.createElement('option');
        opt.value = u.id;
        opt.innerText = u.username;
        auditorSelect.appendChild(opt);
      }
    });

    if (auditorSelect.options.length === 0) {
      auditorSelect.innerHTML = '<option value="">No auditor users found</option>';
    }
  } catch (err) {
    console.error('Failed to load user management panel:', err);
  }
}

window.resetUserPassword = async function(userId, username) {
  const newPassword = prompt(`Enter a new password for "${username}" (min. 6 characters):`);
  if (!newPassword) return; // Cancelled

  if (newPassword.length < 6) {
    alert('Password must be at least 6 characters.');
    return;
  }

  try {
    const res = await fetch(`${API_URL}/api/admin/users/${userId}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword })
    });
    const data = await res.json();
    if (data.error) {
      alert(data.error);
    } else {
      alert(data.message);
    }
  } catch (err) {
    console.error('Password reset failed:', err);
    alert('Network error while resetting password.');
  }
};

window.requestDocumentAccess = async function(docId, docTitle) {
  const reason = prompt(`Requesting access to "${docTitle}" (outside your department).\n\nPlease explain why you need to view this document (required):`);
  if (reason === null) return; // Cancelled

  if (!reason.trim()) {
    alert('A reason is required to request access to a document outside your department.');
    return;
  }

  try {
    const res = await fetch(`${API_URL}/api/documents/${docId}/request-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: reason.trim() })
    });
    const data = await res.json();
    if (data.error) {
      alert(data.error);
    } else {
      alert(data.message);
    }
  } catch (err) {
    console.error('Access request failed:', err);
    alert('Network error while sending the access request.');
  }
};

window.saveUserPermissions = async function(userId) {
  const role = document.getElementById(`userRoleSelect_${userId}`).value;
  const department = document.getElementById(`userDeptSelect_${userId}`).value;
  const status = document.getElementById(`userStatusSelect_${userId}`).value;

  try {
    const res = await fetch(`${API_URL}/api/admin/users/${userId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, department, status })
    });
    if (res.ok) {
      alert('User credentials updated successfully.');
      loadAdminUsers();
    }
  } catch (err) {
    console.error('User update error:', err);
  }
};

// Auditor Time-Box Scope Set (FR-1.4)
async function handleAuditorScopeSubmit(e) {
  e.preventDefault();
  const userId = document.getElementById('auditorUserSelect').value;
  const auditor_start = document.getElementById('auditorStart').value;
  const auditor_end = document.getElementById('auditorEnd').value;
  const auditor_departments = document.getElementById('auditorDepartments').value;

  if (!userId) {
    alert('Select an Auditor user.');
    return;
  }

  // Get current user role/dept values from selects
  const role = document.getElementById(`userRoleSelect_${userId}`).value;
  const department = document.getElementById(`userDeptSelect_${userId}`).value;
  const status = document.getElementById(`userStatusSelect_${userId}`).value;

  try {
    const res = await fetch(`${API_URL}/api/admin/users/${userId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, department, status, auditor_start, auditor_end, auditor_departments })
    });
    if (res.ok) {
      alert('Auditor access limits configured successfully.');
      loadAdminUsers();
    }
  } catch (err) {
    console.error('Auditor scope error:', err);
  }
}

// Config taxonomy rules form loading & saving (FR-3.3)
function loadAdminConfigForm() {
  document.getElementById('adminCategories').value = currentConfig.categories.join(',');
  document.getElementById('adminDepartments').value = currentConfig.departments.join(',');
  document.getElementById('adminMaxSize').value = currentConfig.maxSize;
  document.getElementById('adminRetention').value = currentConfig.retention;
}

async function handleAdminConfigSubmit(e) {
  e.preventDefault();
  const categories = document.getElementById('adminCategories').value.split(',').map(c => c.trim());
  const departments = document.getElementById('adminDepartments').value.split(',').map(d => d.trim());
  const maxSize = parseInt(document.getElementById('adminMaxSize').value);
  const retention = parseInt(document.getElementById('adminRetention').value);

  try {
    const res = await fetch(`${API_URL}/api/admin/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categories, departments, maxSize, retention })
    });
    if (res.ok) {
      alert('Taxonomy & system config settings persisted successfully.');
      await fetchSystemConfig();
    }
  } catch (err) {
    console.error('Config save failure:', err);
  }
}

// Audit Logs Service (FR-6.7)
let cachedAuditLogs = [];

async function loadAccessRequests() {
  const tbody = document.getElementById('accessRequestsTableBody');
  if (!tbody) return;

  const statusFilter = document.getElementById('accessRequestStatusFilter').value;

  try {
    const res = await fetch(`${API_URL}/api/access-requests?status=${encodeURIComponent(statusFilter)}`);
    const requests = await res.json();

    tbody.innerHTML = '';

    if (!Array.isArray(requests) || requests.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center">No ${statusFilter.toLowerCase()} requests.</td></tr>`;
      return;
    }

    requests.forEach(r => {
      const tr = document.createElement('tr');
      const requestedDate = r.request_date ? new Date(r.request_date).toLocaleString() : '-';

      const statusBadge = statusBadgeHtml(r.status);

      const actionCell = r.status === 'Pending'
        ? `<button class="btn btn-success" style="padding:0.35rem 0.7rem; font-size:0.78rem;" onclick="reviewAccessRequest(${r.id}, 'approve')">${icon('check', 12)} Approve</button>
           <button class="btn btn-danger" style="padding:0.35rem 0.7rem; font-size:0.78rem;" onclick="reviewAccessRequest(${r.id}, 'reject')">${icon('x', 12)} Reject</button>`
        : `<span class="text-muted" style="font-size:0.8rem;">Reviewed by ${r.reviewed_by || '-'}</span>`;

      tr.innerHTML = `
        <td class="text-bold">${avatarHtml(r.requested_by)}${r.requested_by}</td>
        <td>${r.document_title || '(deleted document)'} <span class="text-muted" style="font-size:0.78rem;">(${r.ref_number || ''})</span></td>
        <td>${r.department}</td>
        <td>${r.reason ? r.reason : '<span class="text-muted">—</span>'}</td>
        <td>${requestedDate}</td>
        <td>${statusBadge}</td>
        <td><div style="display:flex; gap:0.4rem;">${actionCell}</div></td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Failed to load access requests:', err);
    tbody.innerHTML = `<tr><td colspan="7" class="text-center">Failed to load access requests.</td></tr>`;
  }
}

window.reviewAccessRequest = async function(requestId, action) {
  try {
    const res = await fetch(`${API_URL}/api/access-requests/${requestId}/${action}`, { method: 'POST' });
    const data = await res.json();
    if (data.error) {
      alert(data.error);
    } else {
      loadAccessRequests();
      updateAccessRequestsBadge();
    }
  } catch (err) {
    console.error('Failed to review access request:', err);
    alert('Network error while updating the request.');
  }
};

// Refreshes the pending-count pill next to the "Access Requests" sidebar item
async function updateAccessRequestsBadge() {
  if (!currentUser || !['Reviewer', 'Administrator'].includes(currentUser.role)) return;
  const badge = document.getElementById('accessRequestsBadge');
  if (!badge) return;
  try {
    const res = await fetch(`${API_URL}/api/access-requests?status=Pending`);
    const requests = await res.json();
    const count = Array.isArray(requests) ? requests.length : 0;
    if (count > 0) {
      badge.innerText = count;
      badge.classList.remove('id-hidden');
    } else {
      badge.classList.add('id-hidden');
    }
  } catch (err) {
    console.error('Failed to refresh access requests badge:', err);
  }
}

async function loadAuditLogs() {
  try {
    const res = await fetch(`${API_URL}/api/admin/audit-logs`);
    cachedAuditLogs = await res.json();
    renderAuditLogsList(cachedAuditLogs);
  } catch (err) {
    console.error('Failed to load audit trail:', err);
  }
}

function renderAuditLogsList(logs) {
  const list = document.getElementById('auditLogList');
  list.innerHTML = '';

  if (logs.length === 0) {
    list.innerHTML = '<li>No transactions match search filter.</li>';
    return;
  }

  logs.forEach(log => {
    const li = document.createElement('li');
    
    // Status classification for audit badge
    let badgeType = 'info';
    if (log.action_type.includes('SUCCESS') || log.action_type.includes('UPLOAD') || log.action_type === 'APPROVE_DOCUMENT') {
      badgeType = 'success';
    } else if (log.action_type.includes('FAILURE') || log.action_type.includes('DENIED') || log.action_type === 'INTEGRITY_ALERT') {
      badgeType = 'failure';
    } else if (log.action_type.includes('TAMPER') || log.action_type.includes('PURGE')) {
      badgeType = 'alert';
    }

    const logDate = new Date(log.timestamp).toLocaleString();
    li.innerHTML = `
      <span class="audit-time">${logDate} | IP: ${log.source_ip}</span>
      <span class="audit-badge ${badgeType}">${log.action_type}</span>
      <strong>User: ${log.acting_user}</strong> - ${log.details}
    `;
    list.appendChild(li);
  });
}

function filterAuditLogsUI() {
  const query = document.getElementById('auditSearchInput').value.toLowerCase();
  if (!query) {
    renderAuditLogsList(cachedAuditLogs);
    return;
  }

  const filtered = cachedAuditLogs.filter(l => 
    l.action_type.toLowerCase().includes(query) ||
    l.acting_user.toLowerCase().includes(query) ||
    l.details.toLowerCase().includes(query)
  );
  renderAuditLogsList(filtered);
}