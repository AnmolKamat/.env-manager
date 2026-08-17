// @ts-nocheck
/* ─── Env Manager Webview Client Script ──────────────────────────── */

(function () {
  // Acquire VS Code API
  const vscode = acquireVsCodeApi();

  // ─── State ──────────────────────────────────────────────────────

  let envData = null;
  let privacyMode = false;
  let searchQuery = '';
  let collapsedGroups = new Set();
  let editingCell = null; // { line, field: 'key'|'value' }
  let deleteConfirmLine = null;
  let gitignoreIgnored = false;
  let gitStaged = false;
  let importDiff = null;
  let importFileName = '';

  // ─── Message Handling ───────────────────────────────────────────

  window.addEventListener('message', (event) => {
    const message = event.data;

    switch (message.command) {
      case 'loadData':
        envData = message.data;
        renderApp();
        break;

      case 'updateGitignoreStatus':
        gitignoreIgnored = message.ignored;
        renderToolbar();
        break;

      case 'updateGitStagedStatus':
        gitStaged = message.staged;
        renderToolbar();
        break;

      case 'showImportDiff':
        importDiff = message.diff;
        importFileName = message.fileName;
        renderImportDiff();
        break;
    }
  });

  // ─── Render: App ────────────────────────────────────────────────

  function renderApp() {
    const app = document.getElementById('app');
    if (!app) {
      return;
    }

    app.innerHTML = '';
    app.appendChild(createToolbar());
    app.appendChild(createContent());
  }

  // ─── Render: Toolbar ────────────────────────────────────────────

  function createToolbar() {
    const toolbar = el('div', 'toolbar');

    // Search
    const searchGroup = el('div', 'toolbar-group');
    const searchInput = el('input', 'search-input');
    searchInput.type = 'text';
    searchInput.placeholder = '🔍 Search keys or values...';
    searchInput.value = searchQuery;
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value.toLowerCase();
      renderContent();
    });
    searchGroup.appendChild(searchInput);
    toolbar.appendChild(searchGroup);

    toolbar.appendChild(el('div', 'toolbar-separator'));

    // Gitignore badge
    const gitBadge = el('span', `badge ${gitignoreIgnored ? 'badge-success' : 'badge-warning'}`);
    gitBadge.textContent = gitignoreIgnored ? '🛡 Gitignored' : '⚠️ NOT Gitignored';
    toolbar.appendChild(gitBadge);

    toolbar.appendChild(el('div', 'toolbar-spacer'));

    // Action buttons
    const actions = el('div', 'toolbar-group');

    actions.appendChild(createBtn('🔒', 'Privacy', () => {
      privacyMode = !privacyMode;
      vscode.postMessage({ command: 'togglePrivacy' });
      renderContent();
    }, privacyMode ? 'btn btn-primary' : 'btn'));

    actions.appendChild(createBtn('✨', 'Prettify', () => {
      vscode.postMessage({ command: 'prettify' });
    }));

    actions.appendChild(createBtn('📋', 'Example', () => {
      // This triggers the command via the extension
      vscode.postMessage({ command: 'generateExample' });
    }));

    toolbar.appendChild(actions);

    toolbar.appendChild(el('div', 'toolbar-separator'));

    const actions2 = el('div', 'toolbar-group');

    actions2.appendChild(createBtn('📤', 'Export', () => {
      vscode.postMessage({ command: 'exportEnv', format: 'env' });
    }));

    actions2.appendChild(createBtn('📥', 'Import', () => {
      vscode.postMessage({ command: 'importEnv' });
    }));

    toolbar.appendChild(actions2);

    toolbar.appendChild(el('div', 'toolbar-separator'));

    // Add Variable button
    const addBtn = createBtn('➕', 'Add Variable', () => {
      scrollToAddRow();
    }, 'btn btn-primary');
    toolbar.appendChild(addBtn);

    return toolbar;
  }

  function renderToolbar() {
    const app = document.getElementById('app');
    if (!app) {
      return;
    }
    const oldToolbar = app.querySelector('.toolbar');
    const newToolbar = createToolbar();
    if (oldToolbar) {
      app.replaceChild(newToolbar, oldToolbar);
    }
  }

  // ─── Render: Content ────────────────────────────────────────────

  function createContent() {
    const content = el('div', 'content');

    if (!envData || envData.entries.length === 0) {
      const empty = el('div', 'empty-state');
      empty.innerHTML = `
        <div class="icon">📄</div>
        <p>No environment variables found.<br>Open a .env file or add variables below.</p>
      `;
      content.appendChild(empty);

      // Add a global add-row even when empty
      content.appendChild(createStandaloneAddRow());
      return content;
    }

    // Render each group
    for (const groupName of envData.groupOrder) {
      const entries = envData.groups[groupName] || [];
      if (entries.length === 0) {
        continue;
      }

      const filteredEntries = filterEntries(entries);
      if (filteredEntries.length === 0 && searchQuery) {
        continue;
      }

      content.appendChild(createGroup(groupName, filteredEntries));
    }

    return content;
  }

  function renderContent() {
    const app = document.getElementById('app');
    if (!app) {
      return;
    }
    const oldContent = app.querySelector('.content');
    const newContent = createContent();
    if (oldContent) {
      app.replaceChild(newContent, oldContent);
    } else {
      app.appendChild(newContent);
    }
  }

  // ─── Render: Group ──────────────────────────────────────────────

  function createGroup(name, entries) {
    const group = el('div', 'group');
    const isCollapsed = collapsedGroups.has(name);

    // Header
    const header = el('div', `group-header ${isCollapsed ? 'collapsed' : ''}`);
    header.addEventListener('click', () => {
      if (collapsedGroups.has(name)) {
        collapsedGroups.delete(name);
      } else {
        collapsedGroups.add(name);
      }
      renderContent();
    });

    const chevron = el('span', 'chevron');
    chevron.textContent = '▼';
    header.appendChild(chevron);

    const groupName = el('span', 'group-name');
    groupName.textContent = name;
    header.appendChild(groupName);

    const count = el('span', 'group-count');
    count.textContent = `${entries.length} variable${entries.length !== 1 ? 's' : ''}`;
    header.appendChild(count);

    group.appendChild(header);

    // Body
    const body = el('div', `group-body ${isCollapsed ? 'collapsed' : ''}`);
    if (!isCollapsed) {
      body.style.maxHeight = 'none';
    }

    // Table
    const table = el('table', 'env-table');

    // Table header
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    ['Key', 'Value', 'Actions'].forEach(text => {
      const th = document.createElement('th');
      th.textContent = text;
      if (text === 'Actions') {
        th.style.textAlign = 'right';
      }
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    // Table body
    const tbody = document.createElement('tbody');
    for (const entry of entries) {
      tbody.appendChild(createEntryRow(entry));
    }

    // Add row
    tbody.appendChild(createAddRow(name));

    table.appendChild(tbody);
    body.appendChild(table);
    group.appendChild(body);

    return group;
  }

  // ─── Render: Entry Row ──────────────────────────────────────────

  function createEntryRow(entry) {
    const tr = document.createElement('tr');
    tr.dataset.line = entry.line;

    // Key cell
    const tdKey = document.createElement('td');
    if (editingCell && editingCell.line === entry.line && editingCell.field === 'key') {
      const input = el('input', 'inline-edit');
      input.value = entry.key;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          commitEdit(entry.line, input.value, entry.value);
          editingCell = null;
        } else if (e.key === 'Escape') {
          editingCell = null;
          renderContent();
        }
      });
      input.addEventListener('blur', () => {
        commitEdit(entry.line, input.value, entry.value);
        editingCell = null;
      });
      tdKey.appendChild(input);
      setTimeout(() => input.focus(), 0);
    } else {
      const keySpan = el('span', 'cell-key');
      keySpan.textContent = entry.key;
      keySpan.addEventListener('click', () => {
        editingCell = { line: entry.line, field: 'key' };
        renderContent();
      });
      tdKey.appendChild(keySpan);

      if (entry.isDuplicate) {
        const badge = el('span', 'duplicate-badge');
        badge.textContent = 'DUPLICATE';
        tdKey.appendChild(badge);
      }
    }
    tr.appendChild(tdKey);

    // Value cell
    const tdValue = document.createElement('td');
    if (editingCell && editingCell.line === entry.line && editingCell.field === 'value') {
      const input = el('input', 'inline-edit');
      input.value = entry.value;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          commitEdit(entry.line, entry.key, input.value);
          editingCell = null;
        } else if (e.key === 'Escape') {
          editingCell = null;
          renderContent();
        }
      });
      input.addEventListener('blur', () => {
        commitEdit(entry.line, entry.key, input.value);
        editingCell = null;
      });
      tdValue.appendChild(input);
      setTimeout(() => input.focus(), 0);
    } else {
      const valueSpan = el('span', `cell-value ${privacyMode ? 'privacy-mode' : ''}`);
      valueSpan.textContent = privacyMode ? maskValue(entry.value) : entry.value;
      valueSpan.title = privacyMode ? 'Click to edit (value hidden)' : entry.value;
      valueSpan.addEventListener('click', () => {
        editingCell = { line: entry.line, field: 'value' };
        renderContent();
      });
      tdValue.appendChild(valueSpan);
    }
    tr.appendChild(tdValue);

    // Actions cell
    const tdActions = document.createElement('td');
    tdActions.className = 'actions-cell';

    if (deleteConfirmLine === entry.line) {
      // Show delete confirmation
      const confirm = el('div', 'delete-confirm');
      const label = el('span');
      label.textContent = `Delete ${entry.key}?`;
      confirm.appendChild(label);

      confirm.appendChild(createBtn('✓', '', () => {
        vscode.postMessage({ command: 'deleteEntry', line: entry.line });
        deleteConfirmLine = null;
        // Animate out
        tr.classList.add('deleting');
        setTimeout(() => renderContent(), 300);
      }, 'btn-icon btn-primary'));

      confirm.appendChild(createBtn('✕', '', () => {
        deleteConfirmLine = null;
        renderContent();
      }, 'btn-icon'));

      tdActions.appendChild(confirm);
    } else {
      // Copy key
      const copyKeyBtn = createBtn('📋', '', () => {
        vscode.postMessage({ command: 'copyToClipboard', text: entry.key });
      }, 'btn-icon');
      copyKeyBtn.setAttribute('data-tooltip', 'Copy key');
      tdActions.appendChild(copyKeyBtn);

      // Copy value
      const copyValBtn = createBtn('📄', '', () => {
        vscode.postMessage({ command: 'copyToClipboard', text: entry.value });
      }, 'btn-icon');
      copyValBtn.setAttribute('data-tooltip', 'Copy value');
      tdActions.appendChild(copyValBtn);

      // Delete
      const deleteBtn = createBtn('🗑️', '', () => {
        deleteConfirmLine = entry.line;
        renderContent();
      }, 'btn-icon');
      deleteBtn.setAttribute('data-tooltip', 'Delete');
      tdActions.appendChild(deleteBtn);
    }

    tr.appendChild(tdActions);
    return tr;
  }

  // ─── Render: Add Row ────────────────────────────────────────────

  function createAddRow(group) {
    const tr = document.createElement('tr');
    tr.className = 'add-row';

    const tdKey = document.createElement('td');
    const keyInput = el('input', 'add-input');
    keyInput.placeholder = 'NEW_KEY';
    tdKey.appendChild(keyInput);
    tr.appendChild(tdKey);

    const tdValue = document.createElement('td');
    const valueInput = el('input', 'add-input');
    valueInput.placeholder = 'value';
    tdValue.appendChild(valueInput);
    tr.appendChild(tdValue);

    const tdActions = document.createElement('td');
    tdActions.className = 'actions-cell';
    const addBtn = createBtn('➕', '', () => {
      const key = keyInput.value.trim();
      const value = valueInput.value;
      if (!key) {
        keyInput.style.borderColor = 'var(--vscode-inputValidation-errorBorder, red)';
        return;
      }
      vscode.postMessage({ command: 'addEntry', key, value, group });
      keyInput.value = '';
      valueInput.value = '';
    }, 'btn-icon btn-primary');
    addBtn.setAttribute('data-tooltip', 'Add variable');
    tdActions.appendChild(addBtn);
    tr.appendChild(tdActions);

    // Enter key support
    const handleEnter = (e) => {
      if (e.key === 'Enter') {
        const key = keyInput.value.trim();
        const value = valueInput.value;
        if (!key) {
          return;
        }
        vscode.postMessage({ command: 'addEntry', key, value, group });
        keyInput.value = '';
        valueInput.value = '';
        keyInput.focus();
      }
    };
    keyInput.addEventListener('keydown', handleEnter);
    valueInput.addEventListener('keydown', handleEnter);

    return tr;
  }

  function createStandaloneAddRow() {
    const container = el('div', 'group');
    const body = el('div', 'group-body');

    const table = el('table', 'env-table');
    const tbody = document.createElement('tbody');
    tbody.appendChild(createAddRow('Ungrouped'));
    table.appendChild(tbody);

    body.appendChild(table);
    container.appendChild(body);
    return container;
  }

  // ─── Render: Import Diff ────────────────────────────────────────

  function renderImportDiff() {
    // Remove existing overlay
    const existing = document.querySelector('.import-overlay');
    if (existing) {
      existing.remove();
    }

    if (!importDiff) {
      return;
    }

    const overlay = el('div', 'import-overlay');

    // Header
    const header = el('div', 'import-header');
    const title = el('h2');
    title.textContent = `Import from ${importFileName}`;
    header.appendChild(title);

    header.appendChild(createBtn('✕', 'Cancel', () => {
      importDiff = null;
      const o = document.querySelector('.import-overlay');
      if (o) {
        o.remove();
      }
    }));

    overlay.appendChild(header);

    // Body - diff table
    const body = el('div', 'import-body');

    const table = el('table', 'import-table');

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    ['', 'Status', 'Key', 'Current Value', '', 'Incoming Value'].forEach(text => {
      const th = document.createElement('th');
      th.textContent = text;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const entry of importDiff) {
      const tr = document.createElement('tr');
      tr.className = `diff-${entry.status}`;

      // Checkbox
      const tdCheck = document.createElement('td');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'checkbox';
      checkbox.checked = entry.selected;
      checkbox.addEventListener('change', () => {
        entry.selected = checkbox.checked;
        updateImportSummary();
      });
      tdCheck.appendChild(checkbox);
      tr.appendChild(tdCheck);

      // Status
      const tdStatus = document.createElement('td');
      const statusBadge = el('span', `badge ${getStatusBadgeClass(entry.status)}`);
      statusBadge.textContent = getStatusLabel(entry.status);
      tdStatus.appendChild(statusBadge);
      tr.appendChild(tdStatus);

      // Key
      const tdKey = document.createElement('td');
      tdKey.textContent = entry.key;
      tdKey.style.fontFamily = 'var(--vscode-editor-font-family, monospace)';
      tdKey.style.fontWeight = '600';
      tr.appendChild(tdKey);

      // Current value
      const tdCurrent = document.createElement('td');
      tdCurrent.textContent = entry.currentValue ?? '—';
      tdCurrent.style.fontFamily = 'var(--vscode-editor-font-family, monospace)';
      tr.appendChild(tdCurrent);

      // Arrow
      const tdArrow = document.createElement('td');
      tdArrow.className = 'diff-arrow';
      tdArrow.textContent = entry.status === 'modified' ? '→' : '';
      tr.appendChild(tdArrow);

      // Incoming value
      const tdIncoming = document.createElement('td');
      tdIncoming.textContent = entry.incomingValue ?? '—';
      tdIncoming.style.fontFamily = 'var(--vscode-editor-font-family, monospace)';
      tr.appendChild(tdIncoming);

      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    body.appendChild(table);
    overlay.appendChild(body);

    // Footer
    const footer = el('div', 'import-footer');

    const strategyBtns = el('div', 'strategy-buttons');

    strategyBtns.appendChild(createBtn('🔄', 'Replace All', () => {
      if (confirm('This will replace your entire .env file with the imported content. Continue?')) {
        vscode.postMessage({ command: 'applyImport', strategy: 'replace' });
        importDiff = null;
        const o = document.querySelector('.import-overlay');
        if (o) {
          o.remove();
        }
      }
    }, 'btn btn-danger'));

    strategyBtns.appendChild(createBtn('➕', 'Append New Only', () => {
      vscode.postMessage({ command: 'applyImport', strategy: 'append' });
      importDiff = null;
      const o = document.querySelector('.import-overlay');
      if (o) {
        o.remove();
      }
    }));

    strategyBtns.appendChild(createBtn('✓', 'Apply Selected', () => {
      const selectedKeys = importDiff.filter(e => e.selected).map(e => e.key);
      vscode.postMessage({ command: 'applyImport', strategy: 'manual', selectedKeys });
      importDiff = null;
      const o = document.querySelector('.import-overlay');
      if (o) {
        o.remove();
      }
    }, 'btn btn-primary'));

    footer.appendChild(strategyBtns);

    const summary = el('span', 'summary');
    summary.id = 'import-summary';
    updateImportSummaryText(summary);
    footer.appendChild(summary);

    overlay.appendChild(footer);

    document.body.appendChild(overlay);
  }

  function updateImportSummary() {
    const summary = document.getElementById('import-summary');
    if (summary) {
      updateImportSummaryText(summary);
    }
  }

  function updateImportSummaryText(elSummary) {
    if (!importDiff) {
      return;
    }
    const selected = importDiff.filter(e => e.selected).length;
    const total = importDiff.length;
    const newCount = importDiff.filter(e => e.status === 'new').length;
    const modifiedCount = importDiff.filter(e => e.status === 'modified').length;
    elSummary.textContent = `${selected}/${total} selected · ${newCount} new · ${modifiedCount} modified`;
  }

  // ─── Helpers ────────────────────────────────────────────────────

  function el(tag, className) {
    const element = document.createElement(tag);
    if (className) {
      element.className = className;
    }
    return element;
  }

  function createBtn(icon, text, onClick, className) {
    const btn = el('button', className || 'btn');
    btn.innerHTML = text ? `${icon} ${text}` : icon;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  function maskValue(value) {
    if (!value || value.length <= 4) {
      return '••••';
    }
    const visible = value.slice(0, 3);
    const dots = '•'.repeat(Math.min(value.length - 4, 20));
    const last = value.slice(-1);
    return `${visible}${dots}${last}`;
  }

  function filterEntries(entries) {
    if (!searchQuery) {
      return entries;
    }
    return entries.filter(e =>
      e.key.toLowerCase().includes(searchQuery) ||
      e.value.toLowerCase().includes(searchQuery)
    );
  }

  function commitEdit(line, key, value) {
    vscode.postMessage({ command: 'updateEntry', line, key, value });
  }

  function scrollToAddRow() {
    const addInputs = document.querySelectorAll('.add-row .add-input');
    if (addInputs.length > 0) {
      const lastInput = addInputs[addInputs.length - 2]; // key input of last add row
      if (lastInput) {
        lastInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => lastInput.focus(), 300);
      }
    }
  }

  function getStatusBadgeClass(status) {
    switch (status) {
      case 'new': return 'badge-success';
      case 'modified': return 'badge-warning';
      case 'unchanged': return 'badge-info';
      case 'missing': return 'badge-warning';
      default: return '';
    }
  }

  function getStatusLabel(status) {
    switch (status) {
      case 'new': return 'New';
      case 'modified': return 'Modified';
      case 'unchanged': return 'Unchanged';
      case 'missing': return 'Missing';
      default: return status;
    }
  }

  // ─── Init ───────────────────────────────────────────────────────

  // Request initial data from extension
  vscode.postMessage({ command: 'requestData' });
})();
