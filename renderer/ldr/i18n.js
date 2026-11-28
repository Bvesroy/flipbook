/* ============================================================================
   Local Deep Research bridge — renderer string bundle (i18n).

   Self-contained browser IIFE. No CommonJS, no Node/Electron, no imports.
   The panel exposes exactly:

     window.LDR_I18N = { t(key, vars), locale(), setLocale(locale), available() }

   en is the source of truth; fr is the second locale. A missing key in the
   active locale falls back to en; a key missing in both returns the key string
   itself so a wiring mistake is visible but never fatal.

   Safety contract:
     * t() returns a PLAIN STRING for text nodes only. It never builds markup.
       Interpolated {vars} are stringified with String() and inserted as text;
       consumers MUST assign the result with textContent / value / label text,
       never innerHTML. That is what makes interpolation HTML-free.
     * No function here throws for any input (missing keys, null vars, weird
       locale strings, non-string values, hostile objects with bad toString).

   KEY MAP (for whoever wires the panel; keys mirror renderer/ldr/ldr.js):
     panel.*            panel title, region + tablist aria-labels
     tab.*              the six tab labels
     head.<tab>.*       head() title/subtitle
     section.*          sectionTitle() headings
     field.*            field() labels + select aria-labels
     placeholder.*      input/textarea placeholders
     button.*           every button() label, including busy variants
     status.*           STATUS_WORD values + needsKey/unknown
     counter.*          counterLine() lowercase words
     egress.*.<name>    egress scope name + description (task vocabulary)
     strategy.*         fallback strategy names (+ descriptions)
     engine.*           engine names, kinds, meta choice
     cadence.*          subscription frequency; frequency.* are aliases
     error.*            closed CODES map + action failure sentences
     empty.*            all sentence empty states
     copy.*             UX drop-in strings S1-S5 + retry/cancel/egress copy
     note.*             busy lines, stage/counter/effective notes, streaming
     announce.*         the single polite live-region sentences
     meta.*             chips, roles, default titles
     toast.*            pre-action validation toasts
   ========================================================================== */
(() => {
  'use strict';

  const DEFAULT_LOCALE = 'en';

  /* ------------------------------------------------------------ en (source) */
  const en = {
    /* panel / registration */
    'panel.title': 'Local Deep Research',
    'panel.sectionsLabel': 'Local Deep Research sections',
    'panel.regionLabel': 'Local Deep Research',

    /* tabs */
    'tab.engines': 'Engines',
    'tab.research': 'Research',
    'tab.chat': 'Chat',
    'tab.subscriptions': 'Subscriptions',
    'tab.analytics': 'Analytics',
    'tab.settings': 'Settings',

    /* head titles + subtitles */
    'head.engines.title': 'Engines',
    'head.engines.subtitle': 'The search engines main reports. Keys and network access stay in the main process.',
    'head.research.title': 'Research',
    'head.research.subtitle': 'Start a documented strategy, watch the stage main reports, and read only the findings it returns.',
    'head.chat.title': 'Chat',
    'head.chat.subtitle': 'A multi-turn session with accumulated context. Streamed text is shown as main reports it.',
    'head.subscriptions.title': 'Subscriptions',
    'head.subscriptions.subtitle': 'Recurring research and the digests main has produced. Nothing is scheduled from this window.',
    'head.analytics.title': 'Analytics',
    'head.analytics.subtitle': 'Usage, cost, latency and source health exactly as main counted them.',
    'head.settings.title': 'Settings',
    'head.settings.subtitle': 'Egress, provider configuration and the opt-in local servers. Secrets stay in the main process.',

    /* section titles */
    'section.registeredEngines': 'Registered engines',
    'section.rawEngineSearch': 'Raw engine search',
    'section.results': 'Results',
    'section.runs': 'Runs',
    'section.selectedRun': 'Selected run',
    'section.findings': 'Findings',
    'section.createSubscription': 'Create a subscription',
    'section.subscriptions': 'Subscriptions',
    'section.digests': 'Digests',
    'section.totals': 'Totals',
    'section.byStrategy': 'By strategy',
    'section.byEngine': 'By engine',
    'section.byDay': 'By day',
    'section.sourceHealth': 'Source health',
    'section.egressScope': 'Egress scope',
    'section.providers': 'Providers',
    'section.providerConfiguration': 'Provider configuration',
    'section.localServers': 'Local servers',

    /* field labels / aria-labels */
    'field.engine': 'Engine',
    'field.query': 'Query',
    'field.resultLimit': 'Result limit',
    'field.strategy': 'Strategy',
    'field.question': 'Question',
    'field.egressScope': 'Egress scope',
    'field.allowedEgress': 'Allowed egress',
    'field.session': 'Session',
    'field.message': 'Message',
    'field.name': 'Name',
    'field.cadence': 'Cadence',
    'field.chatSessions': 'Chat session',

    /* placeholders */
    'placeholder.engineQuery': 'Search the engines directly',
    'placeholder.researchQuery': 'The question to research',
    'placeholder.chatMessage': 'Ask a question',
    'placeholder.subName': 'A short name',
    'placeholder.subQuery': 'What to watch for',

    /* buttons */
    'button.searchEngines': 'Search engines',
    'button.searching': 'Searching…',
    'button.startResearch': 'Start research',
    'button.starting': 'Starting…',
    'button.cancelRun': 'Cancel run',
    'button.newChat': 'New chat',
    'button.send': 'Send',
    'button.sending': 'Sending…',
    'button.cancelStream': 'Cancel stream',
    'button.createSubscription': 'Create subscription',
    'button.runNow': 'Run now',
    'button.remove': 'Remove',
    'button.edit': 'Edit',
    'button.start': 'Start',
    'button.stop': 'Stop',
    'button.saveConfiguration': 'Save configuration',
    'button.openSource': 'Open source',

    /* status words (STATUS_WORD + serviceStatus + needs key) */
    'status.queued': 'Queued',
    'status.running': 'Running',
    'status.retrying': 'Retrying',
    'status.completed': 'Complete',
    'status.complete': 'Complete',
    'status.done': 'Complete',
    'status.failed': 'Failed',
    'status.error': 'Failed',
    'status.cancelled': 'Cancelled',
    'status.canceled': 'Cancelled',
    'status.paused': 'Paused',
    'status.active': 'Active',
    'status.inactive': 'Inactive',
    'status.enabled': 'Enabled',
    'status.disabled': 'Disabled',
    'status.stopped': 'Stopped',
    'status.starting': 'Starting',
    'status.available': 'Available',
    'status.unavailable': 'Unavailable',
    'status.ready': 'Ready',
    'status.unknown': 'Unknown',
    'status.needsKey': 'Needs key',

    /* lowercase counter words appended after a number */
    'counter.queued': 'queued',
    'counter.running': 'running',
    'counter.retrying': 'retrying',
    'counter.completed': 'complete',
    'counter.failed': 'failed',
    'counter.cancelled': 'cancelled',
    'counter.total': 'total',
    'counter.active': 'active',
    'counter.findings': 'findings',

    /* egress scopes — names and plain-language descriptions */
    'egress.private.name': 'Private',
    'egress.private.description': 'Local sources and local inference only; no public web engines and no cloud models.',
    'egress.strict.name': 'Strict',
    'egress.strict.description': 'Refuses cloud inference and public engines; only explicitly allowed local sources run.',
    'egress.adaptive.name': 'Adaptive',
    'egress.adaptive.description': 'Picks the safest scope that can still answer; may use public sources when allowed.',
    'egress.public.name': 'Public',
    'egress.public.description': 'Allows public web engines and cloud inference; only public URLs are fetched.',
    'egress.unprotected.name': 'Unprotected',
    'egress.unprotected.description': 'Requires an explicit environment flag and disables the egress guard.',
    'egress.note': 'Egress scopes are a best-effort rail, not an air gap.',

    /* strategies */
    'strategy.quick-summary': 'Quick Summary',
    'strategy.quick-summary.description': 'A short summary of the reported sources.',
    'strategy.detailed-research': 'Detailed Research',
    'strategy.detailed-research.description': 'A deeper pass across several sources with sections.',
    'strategy.report-generation': 'Report Generation',
    'strategy.report-generation.description': 'A structured Markdown report.',
    'strategy.document-analysis': 'Document Analysis',
    'strategy.document-analysis.description': 'Analyses the open document.',
    'strategy.adaptive-agent': 'Adaptive Agent',
    'strategy.adaptive-agent.description': 'Chooses engines per question and stops on diminishing returns.',

    /* engines */
    'engine.meta': 'All engines (meta)',
    'engine.wikipedia': 'Wikipedia',
    'engine.searxng': 'SearXNG',
    'engine.brave': 'Brave',
    'engine.google': 'Google',
    'engine.tavily': 'Tavily',
    'engine.wayback': 'Wayback',
    'engine.github': 'GitHub',
    'engine.guardian': 'Guardian',
    'engine.wikinews': 'Wikinews',
    'engine.elasticsearch': 'Elasticsearch',
    'engine.localDocuments': 'Local documents',
    'engine.arxiv': 'arXiv',
    'engine.pubmed': 'PubMed',
    'engine.semanticScholar': 'Semantic Scholar',
    'engine.kind.web': 'web',
    'engine.kind.local': 'local',

    /* subscription frequency (cadence is the panel's key; frequency is alias) */
    'cadence.hourly': 'Hourly',
    'cadence.daily': 'Daily',
    'cadence.weekly': 'Weekly',
    'cadence.monthly': 'Monthly',
    'frequency.hourly': 'Hourly',
    'frequency.daily': 'Daily',
    'frequency.weekly': 'Weekly',
    'frequency.monthly': 'Monthly',

    /* errors — closed code vocabulary from contracts.js, then action errors */
    'error.invalid': "That question couldn't be read. Try a shorter one.",
    'error.not-found': 'Nothing matched that question.',
    'error.blocked': 'That source is outside the allowed egress scope.',
    'error.offline': 'No network connection; the run did not reach its sources.',
    'error.rate-limited': 'A source slowed down. The run retried once and stopped; try again shortly.',
    'error.cancelled': 'This run was stopped.',
    'error.unavailable': 'No research provider is available right now.',
    'error.error': 'The run could not be completed.',
    'error.requestFailed': 'The request failed.',
    'error.dataUnreadable': 'The data could not be read.',
    'error.capabilityMissing': 'The {action} capability is not available in this build.',
    'error.bridgeMissing': 'Local Deep Research is not available in this build.',
    'error.runCouldNotStart': 'The research run could not start.',
    'error.cancelNotAccepted': 'The run did not accept the cancellation.',
    'error.chatCouldNotStart': 'The chat session could not start.',
    'error.messageCouldNotSend': 'The message could not be sent.',
    'error.chatCancelNotAccepted': 'The chat did not accept the cancellation.',
    'error.egressCouldNotChange': 'The egress scope could not be changed.',
    'error.configCouldNotSave': 'The configuration could not be saved.',
    'error.serverCommandNotAccepted': 'The server did not accept that command.',
    'error.subscriptionCouldNotCreate': 'The subscription could not be created.',
    'error.subscriptionRunNotAccepted': 'The subscription did not accept a run.',
    'error.subscriptionCouldNotRemove': 'The subscription could not be removed.',

    /* empty states — always sentences, never a spinner */
    'empty.bridgeEngines': 'Local Deep Research is not available in this build, so no engine list can be read.',
    'empty.noEngines': 'No engines are registered yet. The main process will list them here when the bridge is ready.',
    'empty.noEngineSearch': 'No search has run yet. Choose an engine, enter a query, and the reported results will appear here.',
    'empty.engineNoResults': 'The engine reported no results for that query. No result has been added or verified here.',
    'empty.noReadableFields': 'This result has no readable fields.',
    'empty.bridgeResearch': 'Local Deep Research is not available in this build, so no research can be started.',
    'empty.noRuns': 'No research runs yet. Enter a question above and start a strategy; its reported stages and findings will appear here.',
    'empty.runNoDetail': 'This run has no readable detail yet. Select it again to ask main for its record.',
    'empty.noFindings': 'No findings have been reported for this run. Nothing has been added or verified here.',
    'empty.bridgeChat': 'Local Deep Research is not available in this build, so no chat session can be opened.',
    'empty.noMessages': 'No messages yet. Start a chat and ask a question; the conversation will appear here.',
    'empty.bridgeSubscriptions': 'Local Deep Research is not available in this build, so no subscriptions can be read.',
    'empty.noSubscriptions': 'No subscriptions yet. Create one above and main will report it here with its reported state.',
    'empty.noDigests': 'No digests have been produced yet. When a subscription runs, main will report its digest here.',
    'empty.bridgeAnalytics': 'Local Deep Research is not available in this build, so no analytics can be read.',
    'empty.noAnalytics': 'No analytics have been recorded yet. Run a search or research strategy and main will report its totals here.',
    'empty.noTotals': 'No total counters were reported in the dashboard.',
    'empty.noStrategyBreakdown': 'No strategy breakdown has been reported yet.',
    'empty.noEngineBreakdown': 'No engine breakdown has been reported yet.',
    'empty.noDayBreakdown': 'No daily breakdown has been reported yet.',
    'empty.noSourceHealth': 'No source health data has been reported yet.',
    'empty.bridgeSettings': 'Local Deep Research is not available in this build, so no settings can be read.',
    'empty.noProviders': 'No local inference providers are configured yet. Main will list them here when one is available.',
    'empty.noEditableConfig': 'No editable configuration values are exposed. Credentials and paths are managed in the main process.',
    'empty.noChatSelected': 'No chat selected',

    /* drop-in UX copy (docs/ldr/ux.md S1-S5) and related states */
    'copy.firstRun': "No research yet. Ask a question to search the sources you've enabled and build a summary you can check. The first run usually finishes in under a minute.",
    'copy.cancelConfirm': 'Cancel this run? Findings already reported are kept; the rest stops.',
    'copy.cancelledPartial': 'Cancelled. Showing the {count} findings reported before you stopped it.',
    'copy.subscriptionsBoundary': 'Digests appear here only — nothing is emailed or sent to a device.',
    'copy.noSubscriptionsLong': 'No subscriptions yet. A subscription re-runs a question on a schedule and keeps each result as a digest here. Nothing is emailed or sent to a device.',
    'copy.rateLimited': 'A source slowed down. The run retried once and stopped. Try again in a little while.',
    'copy.egressBlocked': 'That source is outside the current egress scope. Check the scope under Settings, then run it again.',
    'copy.summaryTag': 'Written by {model} from the reported findings. Read it as a summary, not as a finding.',
    'copy.retrying': 'A source slowed down; trying again in a moment.',
    'copy.queuePaused': 'New runs are paused.',
    'copy.enginesReassurance': 'Works as-is with the sources already enabled; add more under Engines for broader results.',
    'copy.documentHint': 'This strategy needs an open document to analyse.',

    /* notes / busy lines */
    'note.loadingEngines': 'Reading the engine list…',
    'note.loadingRuns': 'Reading the run list…',
    'note.loadingRunDetail': 'Reading the run from main…',
    'note.loadingSubscriptions': 'Reading subscriptions…',
    'note.loadingAnalytics': 'Reading the dashboard…',
    'note.stage': 'Stage: {stage}.',
    'note.counters': 'Counters: {counters}.',
    'note.effectiveScope': 'Effective scope: {scope}.',
    'note.localServers': 'These servers are opt-in and local. Start and stop commands are sent to main; no port, token or key is exposed in this window.',
    'note.streaming': 'The assistant is writing…',

    /* the single polite live region */
    'announce.research': 'Research {status}.',
    'announce.researchWithStage': 'Research {status}, {stage}.',
    'announce.chatStreaming': 'Chat response is streaming.',
    'announce.chat': 'Chat {status}.',
    'announce.digest': 'Digest {status}.',
    'announce.engineSearchResults': 'Engine search reported {count} results.',
    'announce.startingResearch': 'Starting research.',
    'announce.researchSubmitted': 'Research submitted to main.',
    'announce.cancelSent': 'Cancellation sent to main.',
    'announce.newChatReady': 'A new chat session is ready.',
    'announce.newChatRequested': 'A new chat session was requested.',
    'announce.messageSent': 'Message sent. Waiting for the response.',
    'announce.chatCancelSent': 'Chat cancellation sent to main.',
    'announce.subscriptionCreated': 'Subscription creation sent to main.',
    'announce.subscriptionRun': 'Subscription run sent to main.',
    'announce.subscriptionRemoved': 'Subscription removal sent to main.',
    'announce.egressSet': 'Egress scope {scope} sent to main.',
    'announce.configSent': 'Configuration sent to main.',
    'announce.serviceCommand': '{command} command sent to main.',

    /* chips, roles, default titles */
    'meta.public': 'public',
    'meta.local': 'local',
    'meta.score': 'score {score}',
    'meta.unnamedEngine': 'Unnamed engine',
    'meta.digest': 'Digest',
    'meta.you': 'You',
    'meta.assistant': 'Assistant',

    /* pre-action validation toasts */
    'toast.enterQueryEngines': 'Enter a query before searching the engines.',
    'toast.enterQueryResearch': 'Enter a question before starting research.',
    'toast.enterSubscriptionQuery': 'Enter a query for the subscription.'
  };

  /* ---------------------------------------------------------------- fr */
  const fr = {
    'panel.title': 'Recherche approfondie locale',
    'panel.sectionsLabel': 'Sections de la recherche approfondie locale',
    'panel.regionLabel': 'Recherche approfondie locale',

    'tab.engines': 'Moteurs',
    'tab.research': 'Recherche',
    'tab.chat': 'Discussion',
    'tab.subscriptions': 'Abonnements',
    'tab.analytics': 'Statistiques',
    'tab.settings': 'Réglages',

    'head.engines.title': 'Moteurs',
    'head.engines.subtitle': 'Les moteurs de recherche signalés par le processus principal. Les clés et l’accès réseau restent dans le processus principal.',
    'head.research.title': 'Recherche',
    'head.research.subtitle': 'Lancez une stratégie documentée, suivez l’étape signalée par le processus principal et ne lisez que les éléments renvoyés.',
    'head.chat.title': 'Discussion',
    'head.chat.subtitle': 'Une session à plusieurs tours avec un contexte accumulé. Le texte en flux est affiché tel que le processus principal le transmet.',
    'head.subscriptions.title': 'Abonnements',
    'head.subscriptions.subtitle': 'Recherches récurrentes et digests produits par le processus principal. Rien n’est planifié depuis cette fenêtre.',
    'head.analytics.title': 'Statistiques',
    'head.analytics.subtitle': 'Utilisation, coût, latence et santé des sources, exactement tels que le processus principal les a comptés.',
    'head.settings.title': 'Réglages',
    'head.settings.subtitle': 'Portée de sortie, configuration du fournisseur et serveurs locaux activables. Les secrets restent dans le processus principal.',

    'section.registeredEngines': 'Moteurs enregistrés',
    'section.rawEngineSearch': 'Recherche directe par moteur',
    'section.results': 'Résultats',
    'section.runs': 'Exécutions',
    'section.selectedRun': 'Exécution sélectionnée',
    'section.findings': 'Éléments trouvés',
    'section.createSubscription': 'Créer un abonnement',
    'section.subscriptions': 'Abonnements',
    'section.digests': 'Digests',
    'section.totals': 'Totaux',
    'section.byStrategy': 'Par stratégie',
    'section.byEngine': 'Par moteur',
    'section.byDay': 'Par jour',
    'section.sourceHealth': 'Santé des sources',
    'section.egressScope': 'Portée de sortie',
    'section.providers': 'Fournisseurs',
    'section.providerConfiguration': 'Configuration du fournisseur',
    'section.localServers': 'Serveurs locaux',

    'field.engine': 'Moteur',
    'field.query': 'Requête',
    'field.resultLimit': 'Limite de résultats',
    'field.strategy': 'Stratégie',
    'field.question': 'Question',
    'field.egressScope': 'Portée de sortie',
    'field.allowedEgress': 'Sortie autorisée',
    'field.session': 'Session',
    'field.message': 'Message',
    'field.name': 'Nom',
    'field.cadence': 'Fréquence',
    'field.chatSessions': 'Session de discussion',

    'placeholder.engineQuery': 'Rechercher directement dans les moteurs',
    'placeholder.researchQuery': 'La question à étudier',
    'placeholder.chatMessage': 'Posez une question',
    'placeholder.subName': 'Un nom court',
    'placeholder.subQuery': 'Ce qu’il faut surveiller',

    'button.searchEngines': 'Rechercher',
    'button.searching': 'Recherche…',
    'button.startResearch': 'Lancer la recherche',
    'button.starting': 'Démarrage…',
    'button.cancelRun': 'Annuler l’exécution',
    'button.newChat': 'Nouvelle discussion',
    'button.send': 'Envoyer',
    'button.sending': 'Envoi…',
    'button.cancelStream': 'Arrêter le flux',
    'button.createSubscription': 'Créer l’abonnement',
    'button.runNow': 'Exécuter maintenant',
    'button.remove': 'Supprimer',
    'button.edit': 'Modifier',
    'button.start': 'Démarrer',
    'button.stop': 'Arrêter',
    'button.saveConfiguration': 'Enregistrer la configuration',
    'button.openSource': 'Ouvrir la source',

    'status.queued': 'En attente',
    'status.running': 'En cours',
    'status.retrying': 'Nouvelle tentative',
    'status.completed': 'Terminé',
    'status.complete': 'Terminé',
    'status.done': 'Terminé',
    'status.failed': 'Échec',
    'status.error': 'Échec',
    'status.cancelled': 'Annulé',
    'status.canceled': 'Annulé',
    'status.paused': 'En pause',
    'status.active': 'Actif',
    'status.inactive': 'Inactif',
    'status.enabled': 'Activé',
    'status.disabled': 'Désactivé',
    'status.stopped': 'Arrêté',
    'status.starting': 'Démarrage',
    'status.available': 'Disponible',
    'status.unavailable': 'Indisponible',
    'status.ready': 'Prêt',
    'status.unknown': 'Inconnu',
    'status.needsKey': 'Clé requise',

    'counter.queued': 'en attente',
    'counter.running': 'en cours',
    'counter.retrying': 'en nouvelle tentative',
    'counter.completed': 'terminé',
    'counter.failed': 'en échec',
    'counter.cancelled': 'annulé',
    'counter.total': 'total',
    'counter.active': 'actif',
    'counter.findings': 'éléments trouvés',

    'egress.private.name': 'Privé',
    'egress.private.description': 'Uniquement les sources et l’inférence locales : aucun moteur web public ni modèle distant.',
    'egress.strict.name': 'Strict',
    'egress.strict.description': 'Refuse l’inférence distante et les moteurs publics ; seules les sources locales explicitement autorisées sont utilisées.',
    'egress.adaptive.name': 'Adaptatif',
    'egress.adaptive.description': 'Choisit la portée la plus sûre qui puisse encore répondre ; peut utiliser des sources publiques lorsque c’est autorisé.',
    'egress.public.name': 'Public',
    'egress.public.description': 'Autorise les moteurs web publics et l’inférence distante ; seules des URL publiques sont récupérées.',
    'egress.unprotected.name': 'Non protégé',
    'egress.unprotected.description': 'Nécessite un indicateur d’environnement explicite et désactive le garde-fou de sortie.',
    'egress.note': 'Les portées de sortie sont un garde-fou au mieux, et non une étanchéité garantie.',

    'strategy.quick-summary': 'Résumé rapide',
    'strategy.quick-summary.description': 'Un court résumé des sources signalées.',
    'strategy.detailed-research': 'Recherche détaillée',
    'strategy.detailed-research.description': 'Une recherche approfondie sur plusieurs sources, avec des sections.',
    'strategy.report-generation': 'Génération de rapport',
    'strategy.report-generation.description': 'Un rapport structuré en Markdown.',
    'strategy.document-analysis': 'Analyse de document',
    'strategy.document-analysis.description': 'Analyse le document ouvert.',
    'strategy.adaptive-agent': 'Agent adaptatif',
    'strategy.adaptive-agent.description': 'Choisit les moteurs selon la question et s’arrête lorsque les rendements diminuent.',

    'engine.meta': 'Tous les moteurs (méta)',
    'engine.wikipedia': 'Wikipedia',
    'engine.searxng': 'SearXNG',
    'engine.brave': 'Brave',
    'engine.google': 'Google',
    'engine.tavily': 'Tavily',
    'engine.wayback': 'Wayback',
    'engine.github': 'GitHub',
    'engine.guardian': 'Guardian',
    'engine.wikinews': 'Wikinews',
    'engine.elasticsearch': 'Elasticsearch',
    'engine.localDocuments': 'Documents locaux',
    'engine.arxiv': 'arXiv',
    'engine.pubmed': 'PubMed',
    'engine.semanticScholar': 'Semantic Scholar',
    'engine.kind.web': 'web',
    'engine.kind.local': 'local',

    'cadence.hourly': 'Toutes les heures',
    'cadence.daily': 'Chaque jour',
    'cadence.weekly': 'Chaque semaine',
    'cadence.monthly': 'Chaque mois',
    'frequency.hourly': 'Toutes les heures',
    'frequency.daily': 'Chaque jour',
    'frequency.weekly': 'Chaque semaine',
    'frequency.monthly': 'Chaque mois',

    'error.invalid': 'Cette question n’a pas pu être lue. Essayez une formulation plus courte.',
    'error.not-found': 'Rien ne correspond à cette question.',
    'error.blocked': 'Cette source est en dehors de la portée de sortie autorisée.',
    'error.offline': 'Aucune connexion réseau ; l’exécution n’a pas atteint ses sources.',
    'error.rate-limited': 'Une source a ralenti. L’exécution a réessayé une fois puis s’est arrêtée ; réessayez dans un moment.',
    'error.cancelled': 'Cette exécution a été arrêtée.',
    'error.unavailable': 'Aucun fournisseur de recherche n’est disponible pour le moment.',
    'error.error': 'L’exécution n’a pas pu être terminée.',
    'error.requestFailed': 'La requête a échoué.',
    'error.dataUnreadable': 'Les données n’ont pas pu être lues.',
    'error.capabilityMissing': 'La fonction {action} n’est pas disponible dans cette version.',
    'error.bridgeMissing': 'La recherche approfondie locale n’est pas disponible dans cette version.',
    'error.runCouldNotStart': 'L’exécution de la recherche n’a pas pu démarrer.',
    'error.cancelNotAccepted': 'L’exécution n’a pas accepté l’annulation.',
    'error.chatCouldNotStart': 'La session de discussion n’a pas pu démarrer.',
    'error.messageCouldNotSend': 'Le message n’a pas pu être envoyé.',
    'error.chatCancelNotAccepted': 'La discussion n’a pas accepté l’annulation.',
    'error.egressCouldNotChange': 'La portée de sortie n’a pas pu être modifiée.',
    'error.configCouldNotSave': 'La configuration n’a pas pu être enregistrée.',
    'error.serverCommandNotAccepted': 'Le serveur n’a pas accepté cette commande.',
    'error.subscriptionCouldNotCreate': 'L’abonnement n’a pas pu être créé.',
    'error.subscriptionRunNotAccepted': 'L’abonnement n’a pas accepté d’exécution.',
    'error.subscriptionCouldNotRemove': 'L’abonnement n’a pas pu être supprimé.',

    'empty.bridgeEngines': 'La recherche approfondie locale n’est pas disponible dans cette version ; la liste des moteurs ne peut pas être lue.',
    'empty.noEngines': 'Aucun moteur n’est encore enregistré. Le processus principal les affichera ici lorsque le pont sera prêt.',
    'empty.noEngineSearch': 'Aucune recherche n’a encore été lancée. Choisissez un moteur, saisissez une requête, et les résultats signalés apparaîtront ici.',
    'empty.engineNoResults': 'Le moteur n’a signalé aucun résultat pour cette requête. Aucun résultat n’a été ajouté ni vérifié ici.',
    'empty.noReadableFields': 'Ce résultat ne contient aucun champ lisible.',
    'empty.bridgeResearch': 'La recherche approfondie locale n’est pas disponible dans cette version ; aucune recherche ne peut être lancée.',
    'empty.noRuns': 'Aucune exécution pour l’instant. Saisissez une question et lancez une stratégie ; ses étapes et ses éléments apparaîtront ici.',
    'empty.runNoDetail': 'Cette exécution n’a pas encore de détail lisible. Sélectionnez-la à nouveau pour demander son dossier au processus principal.',
    'empty.noFindings': 'Aucun élément n’a été signalé pour cette exécution. Rien n’a été ajouté ni vérifié ici.',
    'empty.bridgeChat': 'La recherche approfondie locale n’est pas disponible dans cette version ; aucune session de discussion ne peut être ouverte.',
    'empty.noMessages': 'Aucun message pour l’instant. Lancez une discussion et posez une question ; la conversation apparaîtra ici.',
    'empty.bridgeSubscriptions': 'La recherche approfondie locale n’est pas disponible dans cette version ; les abonnements ne peuvent pas être lus.',
    'empty.noSubscriptions': 'Aucun abonnement pour l’instant. Créez-en un ci-dessus et le processus principal le signalera ici avec son état.',
    'empty.noDigests': 'Aucun digest n’a encore été produit. Lorsqu’un abonnement s’exécute, le processus principal en signalera le digest ici.',
    'empty.bridgeAnalytics': 'La recherche approfondie locale n’est pas disponible dans cette version ; les statistiques ne peuvent pas être lues.',
    'empty.noAnalytics': 'Aucune statistique n’a encore été enregistrée. Lancez une recherche ou une stratégie et le processus principal affichera ses totaux ici.',
    'empty.noTotals': 'Aucun compteur total n’a été signalé dans le tableau de bord.',
    'empty.noStrategyBreakdown': 'Aucune répartition par stratégie n’a encore été signalée.',
    'empty.noEngineBreakdown': 'Aucune répartition par moteur n’a encore été signalée.',
    'empty.noDayBreakdown': 'Aucune répartition par jour n’a encore été signalée.',
    'empty.noSourceHealth': 'Aucune donnée sur la santé des sources n’a encore été signalée.',
    'empty.bridgeSettings': 'La recherche approfondie locale n’est pas disponible dans cette version ; les réglages ne peuvent pas être lus.',
    'empty.noProviders': 'Aucun fournisseur d’inférence local n’est encore configuré. Le processus principal en affichera ici un lorsqu’il sera disponible.',
    'empty.noEditableConfig': 'Aucune valeur de configuration modifiable n’est exposée. Les identifiants et les chemins sont gérés dans le processus principal.',
    'empty.noChatSelected': 'Aucune discussion sélectionnée',

    'copy.firstRun': 'Aucune recherche pour l’instant. Posez une question pour interroger les sources déjà activées et obtenir un résumé que vous pourrez vérifier. La première exécution prend généralement moins d’une minute.',
    'copy.cancelConfirm': 'Annuler cette exécution ? Les éléments déjà signalés sont conservés ; le reste s’arrête.',
    'copy.cancelledPartial': 'Annulée. Affichage des {count} éléments signalés avant l’arrêt.',
    'copy.subscriptionsBoundary': 'Les digests apparaissent uniquement ici — rien n’est envoyé par e-mail ni vers un appareil.',
    'copy.noSubscriptionsLong': 'Aucun abonnement pour l’instant. Un abonnement relance une question selon une fréquence et conserve chaque résultat ici sous forme de digest. Rien n’est envoyé par e-mail ni vers un appareil.',
    'copy.rateLimited': 'Une source a ralenti. L’exécution a réessayé une fois puis s’est arrêtée. Réessayez dans un petit moment.',
    'copy.egressBlocked': 'Cette source est en dehors de la portée de sortie actuelle. Vérifiez la portée dans les réglages, puis relancez.',
    'copy.summaryTag': 'Rédigé par {model} à partir des éléments signalés. À lire comme un résumé, et non comme un élément de preuve.',
    'copy.retrying': 'Une source a ralenti ; nouvelle tentative dans un instant.',
    'copy.queuePaused': 'Les nouvelles exécutions sont en pause.',
    'copy.enginesReassurance': 'Fonctionne tel quel avec les sources déjà activées ; ajoutez-en d’autres dans Moteurs pour élargir les résultats.',
    'copy.documentHint': 'Cette stratégie nécessite un document ouvert à analyser.',

    'note.loadingEngines': 'Lecture de la liste des moteurs…',
    'note.loadingRuns': 'Lecture de la liste des exécutions…',
    'note.loadingRunDetail': 'Lecture de l’exécution depuis le processus principal…',
    'note.loadingSubscriptions': 'Lecture des abonnements…',
    'note.loadingAnalytics': 'Lecture du tableau de bord…',
    'note.stage': 'Étape : {stage}.',
    'note.counters': 'Compteurs : {counters}.',
    'note.effectiveScope': 'Portée effective : {scope}.',
    'note.localServers': 'Ces serveurs sont activables et locaux. Les commandes de démarrage et d’arrêt sont envoyées au processus principal ; aucun port, jeton ou clé n’est exposé dans cette fenêtre.',
    'note.streaming': 'L’assistant écrit…',

    'announce.research': 'Recherche {status}.',
    'announce.researchWithStage': 'Recherche {status}, {stage}.',
    'announce.chatStreaming': 'La réponse de la discussion est en cours de diffusion.',
    'announce.chat': 'Discussion {status}.',
    'announce.digest': 'Digest {status}.',
    'announce.engineSearchResults': 'La recherche par moteur a signalé {count} résultats.',
    'announce.startingResearch': 'Démarrage de la recherche.',
    'announce.researchSubmitted': 'Recherche transmise au processus principal.',
    'announce.cancelSent': 'Annulation transmise au processus principal.',
    'announce.newChatReady': 'Une nouvelle session de discussion est prête.',
    'announce.newChatRequested': 'Une nouvelle session de discussion a été demandée.',
    'announce.messageSent': 'Message envoyé. En attente de la réponse.',
    'announce.chatCancelSent': 'Annulation de la discussion transmise au processus principal.',
    'announce.subscriptionCreated': 'Création de l’abonnement transmise au processus principal.',
    'announce.subscriptionRun': 'Exécution de l’abonnement transmise au processus principal.',
    'announce.subscriptionRemoved': 'Suppression de l’abonnement transmise au processus principal.',
    'announce.egressSet': 'Portée de sortie {scope} transmise au processus principal.',
    'announce.configSent': 'Configuration transmise au processus principal.',
    'announce.serviceCommand': 'Commande {command} transmise au processus principal.',

    'meta.public': 'public',
    'meta.local': 'local',
    'meta.score': 'score {score}',
    'meta.unnamedEngine': 'Moteur sans nom',
    'meta.digest': 'Digest',
    'meta.you': 'Vous',
    'meta.assistant': 'Assistant',

    'toast.enterQueryEngines': 'Saisissez une requête avant de rechercher dans les moteurs.',
    'toast.enterQueryResearch': 'Saisissez une question avant de lancer la recherche.',
    'toast.enterSubscriptionQuery': 'Saisissez une requête pour l’abonnement.'
  };

  const DICTS = { en, fr };

  let current = DEFAULT_LOCALE;

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  /** Accept 'fr', 'FR', 'fr-FR', 'fr_CA'. Unknown locales never throw. */
  function resolve(locale) {
    if (typeof locale !== 'string') return null;
    const raw = locale.trim().toLowerCase();
    if (!raw) return null;
    if (hasOwn(DICTS, raw)) return raw;
    const base = raw.split(/[-_]/)[0];
    if (hasOwn(DICTS, base)) return base;
    return null;
  }

  function lookup(dict, key) {
    if (!dict || !key) return undefined;
    return hasOwn(dict, key) ? dict[key] : undefined;
  }

  /** Safe String() that survives objects with a hostile/broken toString. */
  function stringify(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try { return String(value); } catch (_) { return ''; }
  }

  function t(key, vars) {
    try {
      if (typeof key !== 'string' || !key) return '';
      let template = lookup(DICTS[current], key);
      if (template === undefined) template = lookup(DICTS[DEFAULT_LOCALE], key);
      if (template === undefined) return key;
      template = stringify(template);
      const bag = vars && typeof vars === 'object' ? vars : {};
      // Always run the replacement so an unresolved {token} is never shown to
      // the user. Unknown names become the empty string, not marked-up text.
      return template.replace(/\{([A-Za-z0-9_.-]+)\}/g, (match, name) => {
        if (!hasOwn(bag, name)) return '';
        return stringify(bag[name]);
      });
    } catch (_) {
      return typeof key === 'string' ? key : '';
    }
  }

  function locale() {
    return current;
  }

  function setLocale(next) {
    try {
      current = resolve(next) || DEFAULT_LOCALE;
    } catch (_) {
      current = DEFAULT_LOCALE;
    }
    return current;
  }

  function available() {
    return Object.keys(DICTS);
  }

  if (typeof window !== 'undefined') {
    window.LDR_I18N = { t, locale, setLocale, available };
  }
})();
