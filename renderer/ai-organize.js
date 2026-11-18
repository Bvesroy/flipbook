/* ============================================================================
   AI Organize Library Workflow Modal
   Controls agent selection, CLI process execution, live progress streaming,
   logs terminal, cancellation, and review/correction of proposed categories.
   ========================================================================== */
(() => {
  const { $, toast } = window.FB;

  let currentStep = 'config'; // config | running | review
  let activeSessionId = null;
  let detectedAgents = [];
  let selectedAgentId = null;
  let activeProposal = null;
  let activeFailed = [];
  let activeRunId = null;
  let logLines = [];
  let verificationCache = new Map(); // agentId -> verification result
  let currentScope = 'all';
  let scopeContext = {};

  // Scrim and modal container
  const scrim = $('aiOrganizeScrim');
  const body = $('aiOrganizeBody');
  const title = $('aiOrganizeTitle');

  function open(initialOptions = {}) {
    if (!scrim) return;
    scrim.hidden = false;
    currentStep = 'config';
    scopeContext = initialOptions || {};
    loadConfigStep();
  }

  function close() {
    if (activeSessionId) {
      if (confirm('An AI organization session is currently running. Do you want to cancel it?')) {
        cancelCurrentSession();
      } else {
        return;
      }
    }
    if (scrim) scrim.hidden = true;
    activeSessionId = null;
  }

  function cancelCurrentSession() {
    if (activeSessionId) {
      window.flipbook.ai.cancelOrganize(activeSessionId);
      activeSessionId = null;
      toast('AI organization cancelled');
    }
    currentStep = 'config';
    loadConfigStep();
  }

  // ------------------------- STEP 1: CONFIG -------------------------
  async function loadConfigStep() {
    if (!body) return;
    if (title) title.textContent = 'AI Organize Library';

    body.replaceChildren();

    const loadingEl = document.createElement('div');
    loadingEl.className = 'ai-modal__loading';
    loadingEl.textContent = 'Detecting and verifying available AI agents…';
    body.appendChild(loadingEl);

    try {
      detectedAgents = await window.flipbook.ai.detectAgents();
    } catch (err) {
      detectedAgents = [];
    }

    // Run quick verification for agents
    for (const agent of detectedAgents) {
      if (agent.isAvailable && !verificationCache.has(agent.id)) {
        try {
          const v = await window.flipbook.ai.verifyAgent(agent.id);
          verificationCache.set(agent.id, v);
        } catch (_) {}
      }
    }

    body.replaceChildren();

    const frag = document.createDocumentFragment();

    // Introduction & security notice
    const intro = document.createElement('div');
    intro.className = 'ai-modal__intro';
    intro.innerHTML = `
      <p class="ai-modal__p">
        Launch an autonomous AI coding agent CLI to analyze your library's document metadata and text content,
        construct a hierarchical knowledge tree (subjects, topics, subtopics), and assign multi-category classifications and tags.
      </p>
      <div class="ai-modal__notice">
        <span class="ai-modal__notice-icon">${window.Icons.icon('info', { size: 14 }).outerHTML}</span>
        <span class="ai-modal__notice-text">
          <strong>Security & Privacy:</strong> Document content is treated strictly as untrusted data and will not execute instructions.
          Processing executes locally via your configured CLI agent without uploading files.
        </span>
      </div>
    `;
    frag.appendChild(intro);

    // Document Scope Section
    const allBooks = window.Store.state.books || [];
    const selectionId = window.Store.state.selectionId;
    const currentView = window.Store.state.view;
    const currentCategoryId = window.Store.state.categoryId;

    const uncategorizedCount = allBooks.filter((b) => {
      // Check if book has categories
      return !b.category && !b.subcategory;
    }).length;

    const scopeSection = document.createElement('div');
    scopeSection.className = 'ai-modal__section';
    const scopeTitle = document.createElement('h3');
    scopeTitle.className = 'ai-modal__h3';
    scopeTitle.textContent = '1. Organization Scope';
    scopeSection.appendChild(scopeTitle);

    const scopeList = document.createElement('div');
    scopeList.className = 'ai-scope-choices';

    const scopes = [
      {
        id: 'all',
        label: `Entire library (${allBooks.length} books)`
      },
      {
        id: 'unorganized',
        label: `Uncategorized documents only (${uncategorizedCount} books)`
      }
    ];

    if (selectionId != null) {
      const selBook = window.Store.selectedBook();
      const selTitle = selBook ? `"${selBook.title}"` : `Book #${selectionId}`;
      scopes.push({
        id: 'selected',
        label: `Selected document: ${selTitle}`
      });
    }

    if (currentView === 'category' && currentCategoryId) {
      scopes.push({
        id: 'category',
        label: `Current category (ID: ${currentCategoryId})`
      });
    }

    if (activeFailed.length > 0) {
      scopes.push({
        id: 'failed',
        label: `Retry failed documents (${activeFailed.length} books)`
      });
    }

    if (!currentScope || !scopes.some((s) => s.id === currentScope)) {
      currentScope = 'all';
    }

    for (const sc of scopes) {
      const label = document.createElement('label');
      label.className = 'ai-radio-label';

      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'aiScope';
      radio.value = sc.id;
      radio.checked = sc.id === currentScope;
      radio.addEventListener('change', () => {
        currentScope = sc.id;
      });

      const span = document.createElement('span');
      span.textContent = sc.label;

      label.appendChild(radio);
      label.appendChild(span);
      scopeList.appendChild(label);
    }

    scopeSection.appendChild(scopeList);
    frag.appendChild(scopeSection);

    // Agent Selection Section
    const agentGroup = document.createElement('div');
    agentGroup.className = 'ai-modal__section';
    const groupLabel = document.createElement('h3');
    groupLabel.className = 'ai-modal__h3';
    groupLabel.textContent = '2. Select AI Agent CLI';
    agentGroup.appendChild(groupLabel);

    const list = document.createElement('div');
    list.className = 'ai-agent-cards';

    if (!selectedAgentId) {
      // A real CLI gives the richer taxonomy, so prefer one that is installed.
      // The built-in analyzer is always there to fall back on, and it is the
      // only option on a machine with no agent CLI at all.
      const cli = detectedAgents.find((a) => a.isAvailable && a.id !== 'builtin');
      const builtin = detectedAgents.find((a) => a.id === 'builtin');
      selectedAgentId = (cli && cli.id) || (builtin && builtin.id) || (detectedAgents[0] ? detectedAgents[0].id : 'builtin');
    }

    for (const agent of detectedAgents) {
      const v = verificationCache.get(agent.id);
      const isReady = agent.isAvailable && (!v || v.canLaunch);

      const card = document.createElement('label');
      card.className = 'ai-agent-card' + (isReady ? '' : ' is-unavailable') + (agent.id === selectedAgentId ? ' is-selected' : '');

      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'agentSelection';
      radio.value = agent.id;
      radio.checked = agent.id === selectedAgentId;
      radio.addEventListener('change', () => {
        selectedAgentId = agent.id;
        loadConfigStep();
      });

      const header = document.createElement('div');
      header.className = 'ai-agent-card__header';

      const name = document.createElement('span');
      name.className = 'ai-agent-card__name';
      name.textContent = agent.name;

      const badge = document.createElement('span');
      let badgeClass = 'ai-badge ';
      let badgeText = 'Not Detected';

      if (isReady) {
        badgeClass += 'ai-badge--success';
        badgeText = agent.isBuiltin ? 'Always available' : (v && v.version ? `Ready (${v.version})` : 'Available');
      } else if (agent.isAvailable && v && !v.canLaunch) {
        badgeClass += 'ai-badge--neutral';
        badgeText = 'Launch Failed';
      } else {
        badgeClass += 'ai-badge--neutral';
        badgeText = 'Not Installed';
      }

      badge.className = badgeClass;
      badge.textContent = badgeText;

      header.appendChild(name);
      header.appendChild(badge);

      const desc = document.createElement('div');
      desc.className = 'ai-agent-card__desc';
      desc.textContent = agent.description;

      const pathText = document.createElement('div');
      pathText.className = 'ai-agent-card__path';
      pathText.textContent = agent.executablePath || 'No path configured';

      card.appendChild(radio);
      card.appendChild(header);
      card.appendChild(desc);
      card.appendChild(pathText);

      list.appendChild(card);
    }

    agentGroup.appendChild(list);
    frag.appendChild(agentGroup);

    // Configuration / Custom path field for selected agent
    const curAgent = detectedAgents.find((a) => a.id === selectedAgentId);
    const configSection = document.createElement('div');
    configSection.className = 'ai-modal__section';

    const cfgTitle = document.createElement('h3');
    cfgTitle.className = 'ai-modal__h3';
    cfgTitle.textContent = `3. Agent CLI Settings (${curAgent ? curAgent.name : 'Selected Agent'})`;
    configSection.appendChild(cfgTitle);

    const pathRow = document.createElement('div');
    pathRow.className = 'ai-config-row';

    const pathLabel = document.createElement('label');
    pathLabel.className = 'ai-config-label';
    pathLabel.textContent = 'Executable Path:';

    const pathInput = document.createElement('input');
    pathInput.type = 'text';
    pathInput.className = 'input ai-config-input';
    pathInput.id = 'aiAgentPathInput';
    pathInput.value = curAgent ? (curAgent.executablePath || '') : '';
    pathInput.placeholder = '/opt/homebrew/bin/opencode or opencode';

    pathRow.appendChild(pathLabel);
    pathRow.appendChild(pathInput);
    configSection.appendChild(pathRow);

    const argsRow = document.createElement('div');
    argsRow.className = 'ai-config-row';

    const argsLabel = document.createElement('label');
    argsLabel.className = 'ai-config-label';
    argsLabel.textContent = 'Command Arguments:';

    const argsInput = document.createElement('input');
    argsInput.type = 'text';
    argsInput.className = 'input ai-config-input';
    argsInput.id = 'aiAgentArgsInput';
    argsInput.value = curAgent ? (curAgent.argsTemplate || '') : '';
    argsInput.placeholder = '-p --no-session @{taskFile}';

    argsRow.appendChild(argsLabel);
    argsRow.appendChild(argsInput);
    configSection.appendChild(argsRow);

    // The built-in analyzer has no executable and no arguments: showing path
    // fields for it would invite the reader to configure something that is not
    // used.
    const builtinSelected = Boolean(curAgent && (curAgent.isBuiltin || curAgent.id === 'builtin'));
    if (builtinSelected) {
      pathRow.hidden = true;
      argsRow.hidden = true;
    }

    // Diagnostics / Verify Test Button
    const verifyRow = document.createElement('div');
    verifyRow.style.marginTop = 'var(--space-2)';
    verifyRow.style.display = 'flex';
    verifyRow.style.alignItems = 'center';
    verifyRow.style.gap = 'var(--space-2)';

    const testBtn = document.createElement('button');
    testBtn.type = 'button';
    testBtn.className = 'btn btn--quiet btn--sm';
    testBtn.textContent = 'Test CLI Launch';

    const testResultSpan = document.createElement('span');
    testResultSpan.style.fontSize = 'var(--text-xs)';
    testResultSpan.style.color = 'var(--fg-secondary)';

    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      testResultSpan.textContent = 'Testing execution…';
      try {
        const v = await window.flipbook.ai.verifyAgent(selectedAgentId, pathInput.value.trim());
        verificationCache.set(selectedAgentId, v);
        if (v.canLaunch) {
          testResultSpan.style.color = '#34c759';
          testResultSpan.textContent = `✓ Executable verified: ${v.version || 'OK'}`;
        } else {
          testResultSpan.style.color = 'var(--danger, #ff453a)';
          testResultSpan.textContent = `✗ ${v.error || 'Launch failed'}`;
        }
      } catch (err) {
        testResultSpan.style.color = 'var(--danger, #ff453a)';
        testResultSpan.textContent = `✗ ${err.message}`;
      } finally {
        testBtn.disabled = false;
      }
    });

    verifyRow.appendChild(testBtn);
    verifyRow.appendChild(testResultSpan);
    if (builtinSelected) verifyRow.hidden = true;
    configSection.appendChild(verifyRow);

    // Fallback Option checkbox
    const fallbackRow = document.createElement('div');
    fallbackRow.style.marginTop = 'var(--space-3)';
    const fallbackLabel = document.createElement('label');
    fallbackLabel.className = 'ai-radio-label';
    const fallbackCheck = document.createElement('input');
    fallbackCheck.type = 'checkbox';
    fallbackCheck.id = 'aiAllowFallback';
    fallbackCheck.checked = true; // An agent that fails still leaves a usable result, and the review step says which happened.
    const fallbackSpan = document.createElement('span');
    fallbackSpan.textContent = 'If the agent fails or returns nothing usable, finish with the built-in analyzer (the review step says which one ran)';
    fallbackLabel.appendChild(fallbackCheck);
    fallbackLabel.appendChild(fallbackSpan);
    fallbackRow.appendChild(fallbackLabel);
    configSection.appendChild(fallbackRow);

    frag.appendChild(configSection);

    // Footer actions
    const footer = document.createElement('div');
    footer.className = 'ai-modal__footer';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn btn--quiet';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', close);

    const startBtn = document.createElement('button');
    startBtn.className = 'btn btn--primary';
    startBtn.innerHTML = `${window.Icons.icon('sparkles', { size: 14 }).outerHTML} <span>Start AI Organize</span>`;
    startBtn.disabled = curAgent && !curAgent.isAvailable && !pathInput.value.trim();

    pathInput.addEventListener('input', () => {
      startBtn.disabled = !pathInput.value.trim();
    });

    startBtn.addEventListener('click', async () => {
      const customPath = pathInput.value.trim();
      const customArgs = argsInput.value.trim();
      if (curAgent) {
        await window.flipbook.ai.saveAgentConfig({
          [curAgent.id]: {
            customPath,
            argsTemplate: customArgs
          }
        });
      }

      startOrganizeFlow({
        agentId: selectedAgentId,
        customExecutable: customPath,
        customArgs,
        scope: currentScope,
        allowFallback: fallbackCheck.checked,
        bookIds: currentScope === 'selected' && selectionId != null ? [selectionId] : (currentScope === 'failed' ? activeFailed.map((f) => f.bookId) : null),
        categoryId: currentScope === 'category' ? currentCategoryId : null
      });
    });

    footer.appendChild(cancelBtn);
    footer.appendChild(startBtn);
    frag.appendChild(footer);

    body.appendChild(frag);
  }

  // ------------------------- STEP 2: RUNNING & PROGRESS -------------------------
  async function startOrganizeFlow({
    agentId,
    customExecutable,
    customArgs,
    scope,
    allowFallback,
    bookIds,
    categoryId
  }) {
    currentStep = 'running';
    if (title) title.textContent = 'AI Organizing Library…';

    body.replaceChildren();

    const container = document.createElement('div');
    container.className = 'ai-running';

    const header = document.createElement('div');
    header.className = 'ai-running__header';

    const statusMsg = document.createElement('div');
    statusMsg.className = 'ai-running__status';
    statusMsg.id = 'aiRunningStatus';
    statusMsg.textContent = 'Preparing document context and launching agent…';

    const spinner = document.createElement('div');
    spinner.className = 'ai-running__spinner';

    header.appendChild(spinner);
    header.appendChild(statusMsg);
    container.appendChild(header);

    // Progress bar
    const bar = document.createElement('div');
    bar.className = 'progress';
    const fill = document.createElement('div');
    fill.className = 'progress__fill';
    fill.id = 'aiRunningBar';
    fill.style.transform = 'scaleX(0.05)';
    bar.appendChild(fill);
    container.appendChild(bar);

    // Terminal log view
    const termWrap = document.createElement('div');
    termWrap.className = 'ai-terminal';
    const termHead = document.createElement('div');
    termHead.className = 'ai-terminal__head';
    termHead.textContent = 'Agent Execution Console';
    const termLogs = document.createElement('pre');
    termLogs.className = 'ai-terminal__body';
    termLogs.id = 'aiTerminalLogs';
    termLogs.textContent = 'Initializing background execution session…\n';

    termWrap.appendChild(termHead);
    termWrap.appendChild(termLogs);
    container.appendChild(termWrap);

    // Footer with cancel
    const footer = document.createElement('div');
    footer.className = 'ai-modal__footer';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn btn--danger';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', cancelCurrentSession);

    footer.appendChild(cancelBtn);
    container.appendChild(footer);

    body.appendChild(container);

    // Listen to real-time progress and logs
    logLines = [];
    const unsubscribeProgress = window.flipbook.ai.onProgress((p) => {
      const statusEl = $('aiRunningStatus');
      const barEl = $('aiRunningBar');
      if (statusEl && p.message) statusEl.textContent = p.message;
      if (barEl && p.total > 0) {
        const ratio = Math.max(0.05, Math.min(1, p.current / p.total));
        barEl.style.transform = `scaleX(${ratio})`;
      }
    });

    const unsubscribeLog = window.flipbook.ai.onLog((l) => {
      const logsEl = $('aiTerminalLogs');
      if (logsEl && l.text) {
        logsEl.textContent += l.text;
        logsEl.scrollTop = logsEl.scrollHeight;
      }
    });

    try {
      const result = await window.flipbook.ai.startOrganize({
        agentId,
        customExecutable,
        customArgs,
        scope,
        allowFallback,
        bookIds,
        categoryId
      });

      unsubscribeProgress();
      unsubscribeLog();

      activeProposal = result.proposal;
      activeFailed = result.failedDocuments || [];
      activeRunId = result.runId || null;
      loadReviewStep(result);
    } catch (err) {
      unsubscribeProgress();
      unsubscribeLog();
      toast('AI Organization error: ' + err.message, { kind: 'error' });
      // Show error in terminal and provide options
      const logsEl = $('aiTerminalLogs');
      if (logsEl) {
        logsEl.textContent += `\n[Fatal Error] ${err.message}\n`;
        logsEl.scrollTop = logsEl.scrollHeight;
      }
      const statusEl = $('aiRunningStatus');
      if (statusEl) {
        statusEl.textContent = `Failed: ${err.message}`;
        statusEl.style.color = 'var(--danger, #ff453a)';
      }
    }
  }

  // ------------------------- STEP 3: REVIEW & CORRECTION -------------------------
  function loadReviewStep(runResult = {}) {
    currentStep = 'review';
    if (title) title.textContent = 'Review & Approve Organization';

    body.replaceChildren();

    if (!activeProposal || !activeProposal.categories || !activeProposal.assignments) {
      body.textContent = 'No organization proposal was generated.';
      return;
    }

    const frag = document.createDocumentFragment();

    // Summary banner
    const summary = document.createElement('div');
    summary.className = 'ai-review__summary';
    summary.innerHTML = `
      <div class="ai-review__stat">
        <span class="ai-review__stat-val">${activeProposal.categories.length}</span>
        <span class="ai-review__stat-label">Categories & Topics</span>
      </div>
      <div class="ai-review__stat">
        <span class="ai-review__stat-val">${activeProposal.assignments.length}</span>
        <span class="ai-review__stat-label">Documents Categorized</span>
      </div>
      <div class="ai-review__stat">
        <span class="ai-review__stat-val ${activeFailed.length ? 'ai-review__stat-val--warn' : ''}">${activeFailed.length}</span>
        <span class="ai-review__stat-label">Failed / Partial</span>
      </div>
    `;
    frag.appendChild(summary);

    // Provenance badge
    const provDiv = document.createElement('div');
    provDiv.className = 'ai-review__prov';
    provDiv.style.marginBottom = 'var(--space-3)';
    provDiv.style.fontSize = 'var(--text-xs)';
    provDiv.style.color = 'var(--fg-secondary)';
    const viaName = runResult.agentName || 'Agent';
    const viaNote = runResult.builtin
      ? '<span class="ai-badge ai-badge--neutral" style="margin-left:6px;">Built-in analyzer · no CLI, no network</span>'
      : runResult.fallbackUsed
        ? `<span class="ai-badge ai-badge--neutral" style="margin-left:6px;">${viaName} returned nothing usable — completed by the built-in analyzer</span>`
        : '<span class="ai-badge ai-badge--success" style="margin-left:6px;">Agent CLI execution</span>';
    provDiv.innerHTML = `<span>Executed via: <strong>${viaName}</strong></span>${viaNote}`;
    frag.appendChild(provDiv);

    // Segmented view toggle: Categories Hierarchy vs Document Assignments vs Failed
    let activeTab = 'categories';
    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'segmented segmented--tabs';
    tabsWrap.innerHTML = `
      <button class="segmented__btn is-active" data-revtab="categories">Category Hierarchy (${activeProposal.categories.length})</button>
      <button class="segmented__btn" data-revtab="documents">Document Assignments (${activeProposal.assignments.length})</button>
      <button class="segmented__btn" data-revtab="failed">Failed / Skipped (${activeFailed.length})</button>
    `;
    frag.appendChild(tabsWrap);

    const tabContent = document.createElement('div');
    tabContent.className = 'ai-review__tabcontent';
    frag.appendChild(tabContent);

    function renderTab(tab) {
      activeTab = tab;
      tabsWrap.querySelectorAll('.segmented__btn').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.revtab === tab);
      });
      tabContent.replaceChildren();

      if (tab === 'categories') {
        const catList = document.createElement('div');
        catList.className = 'ai-review__catlist';

        for (const cat of activeProposal.categories) {
          const item = document.createElement('div');
          item.className = 'ai-review__catitem';
          const depth = (cat.path || []).length - 1;
          item.style.paddingLeft = `${Math.max(8, depth * 18 + 8)}px`;

          const pathSpan = document.createElement('span');
          pathSpan.className = 'ai-review__catpath';
          pathSpan.textContent = (cat.path || []).join('  ›  ');

          item.appendChild(pathSpan);

          if (cat.description) {
            const descSpan = document.createElement('span');
            descSpan.style.marginLeft = 'auto';
            descSpan.style.fontSize = '10px';
            descSpan.style.color = 'var(--fg-tertiary)';
            descSpan.textContent = cat.description;
            item.appendChild(descSpan);
          }

          catList.appendChild(item);
        }
        tabContent.appendChild(catList);
      } else if (tab === 'documents') {
        const docList = document.createElement('div');
        docList.className = 'ai-review__doclist';

        for (const assign of activeProposal.assignments) {
          const book = window.Store.state.books.find((b) => b.id === assign.bookId) || { id: assign.bookId, title: `Book #${assign.bookId}` };

          const row = document.createElement('div');
          row.className = 'ai-review__docrow';

          const docTitle = document.createElement('div');
          docTitle.className = 'ai-review__doctitle';
          docTitle.textContent = book.title || 'Untitled';

          const catPaths = document.createElement('div');
          catPaths.className = 'ai-review__doccats';
          for (const p of assign.categoryPaths || []) {
            const badge = document.createElement('span');
            badge.className = 'ai-badge ai-badge--cat';
            badge.textContent = Array.isArray(p) ? p.join(' › ') : String(p);
            catPaths.appendChild(badge);
          }

          const tagList = document.createElement('div');
          tagList.className = 'ai-review__doctags';
          for (const t of assign.tags || []) {
            const pill = document.createElement('span');
            pill.className = 'tag-pill';
            pill.textContent = `#${t}`;
            tagList.appendChild(pill);
          }

          const metaRow = document.createElement('div');
          metaRow.style.display = 'flex';
          metaRow.style.alignItems = 'center';
          metaRow.style.gap = 'var(--space-2)';
          metaRow.style.fontSize = '11px';
          metaRow.style.color = 'var(--fg-secondary)';

          const conf = assign.confidence != null ? Math.round(assign.confidence * 100) : 95;
          const confBadge = document.createElement('span');
          confBadge.className = 'ai-badge ai-badge--success';
          confBadge.textContent = `${conf}% confidence`;
          metaRow.appendChild(confBadge);

          if (assign.explanation) {
            const expl = document.createElement('span');
            expl.textContent = assign.explanation;
            metaRow.appendChild(expl);
          }

          row.appendChild(docTitle);
          row.appendChild(catPaths);
          row.appendChild(tagList);
          row.appendChild(metaRow);
          docList.appendChild(row);
        }
        tabContent.appendChild(docList);
      } else if (tab === 'failed') {
        if (activeFailed.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'ai-review__empty';
          empty.textContent = 'All documents were processed successfully with no extraction failures.';
          tabContent.appendChild(empty);
        } else {
          const failedList = document.createElement('div');
          failedList.className = 'ai-review__failedlist';
          for (const f of activeFailed) {
            const item = document.createElement('div');
            item.className = 'ai-review__faileditem';
            item.innerHTML = `
              <strong>${f.title || `Book #${f.bookId}`}</strong>
              <div class="ai-review__failedreason">${f.reason || 'Unknown extraction error'}</div>
            `;
            failedList.appendChild(item);
          }

          const retryBtn = document.createElement('button');
          retryBtn.className = 'btn btn--quiet btn--sm';
          retryBtn.style.alignSelf = 'flex-start';
          retryBtn.style.marginTop = 'var(--space-2)';
          retryBtn.textContent = 'Retry Failed Documents';
          retryBtn.addEventListener('click', () => {
            currentScope = 'failed';
            loadConfigStep();
          });
          failedList.appendChild(retryBtn);

          tabContent.appendChild(failedList);
        }
      }
    }

    tabsWrap.querySelectorAll('.segmented__btn').forEach((b) => {
      b.addEventListener('click', () => renderTab(b.dataset.revtab));
    });

    renderTab('categories');

    // Preservation Checkbox
    const optRow = document.createElement('div');
    optRow.style.marginTop = 'var(--space-3)';
    const optLabel = document.createElement('label');
    optLabel.className = 'ai-radio-label';
    const preserveCheck = document.createElement('input');
    preserveCheck.type = 'checkbox';
    preserveCheck.checked = true;
    const optSpan = document.createElement('span');
    optSpan.textContent = 'Preserve existing user-created categories and tags';
    optLabel.appendChild(preserveCheck);
    optLabel.appendChild(optSpan);
    optRow.appendChild(optLabel);
    frag.appendChild(optRow);

    // Footer actions
    const footer = document.createElement('div');
    footer.className = 'ai-modal__footer';

    const discardBtn = document.createElement('button');
    discardBtn.className = 'btn btn--quiet';
    discardBtn.textContent = 'Discard';
    discardBtn.addEventListener('click', async () => {
      if (activeRunId) {
        try {
          await window.flipbook.ai.discardOrganize(activeRunId, 'discarded before applying');
        } catch (_) {}
      }
      close();
    });

    const applyBtn = document.createElement('button');
    applyBtn.className = 'btn btn--primary';
    applyBtn.innerHTML = `${window.Icons.icon('check', { size: 14 }).outerHTML} <span>Apply to Library</span>`;
    applyBtn.addEventListener('click', async () => {
      applyBtn.disabled = true;
      try {
        const result = await window.flipbook.ai.applyOrganize(activeProposal, {
          preserveExisting: preserveCheck.checked,
          reindexSearch: true,
          failedCount: activeFailed.length,
          run: {
            runId: activeRunId,
            agentId: runResult.agentId || null,
            agentName: runResult.agentName || null,
            fallbackUsed: Boolean(runResult.fallbackUsed)
          }
        });
        toast(`Library organized: ${result.createdCategoriesCount} new folders, ${result.assignedDocumentsCount} documents filed. They are listed in Archives.`);
        close();
        if (window.Organization && window.Organization.refreshCategories) {
          await window.Organization.refreshCategories();
        }
        // The Archives badge and page are derived from the same rows that just
        // changed, so re-read them rather than incrementing a counter by hand.
        if (window.ArchivesView && window.ArchivesView.load) {
          try {
            await window.ArchivesView.load();
          } catch (_) {}
        }
        if (window.Library && window.Library.refresh) {
          await window.Library.refresh();
        }
      } catch (err) {
        applyBtn.disabled = false;
        toast('Failed to apply organization: ' + err.message, { kind: 'error' });
      }
    });

    footer.appendChild(discardBtn);
    footer.appendChild(applyBtn);
    frag.appendChild(footer);

    body.appendChild(frag);
  }

  // Setup close button and escape key
  function init() {
    $('aiOrganizeClose')?.addEventListener('click', close);
    scrim?.addEventListener('mousedown', (e) => {
      if (e.target === scrim) close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && scrim && !scrim.hidden) {
        close();
      }
    });
  }

  window.AIOrganizeModal = {
    init,
    open,
    close
  };
})();
