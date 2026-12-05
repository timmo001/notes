import QtQuick
import QtQuick.Controls
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui

Panel {
  id: root
  moduleName: "timmo.notes"

  property var anchorItem: null
  property var hostWidget: null
  property var service: null
  readonly property var barIdentity: hostWidget || root
  readonly property color foreground: bar ? bar.foreground : Commons.Color.foreground
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family
  readonly property PanelLook look: PanelLook { foreground: root.foreground }
  property string view: "overview"
  property string previousView: "overview"
  property var selectedNote: null
  property string selectedListView: "notes"
  property string agentMode: "default"
  property string repositoryFilter: "all"
  property string tagFilter: "all"
  property string priorityFilter: "all"
  property string sortField: "modified"
  property bool sortAscending: false
  property string groupMode: "repo"
  property var collapsedGroups: ({})
  property string pendingMutation: ""
  property string pendingCreateView: "notes"
  property string createKind: "note"
  property string createRepositorySearch: ""
  property string selectedCreateRepository: ""
  property bool awaitingEditRead: false
  property var repositories: []
  property string captureRepositorySearch: ""
  property string selectedCaptureRepository: ""
  readonly property bool captureAvailable: service ? service.captureAvailable : false
  property string statusText: ""
  readonly property string captureQueueText: {
    var total = service ? service.captureQueue.length : 0
    if (service && service.activeCapture) return total > 1 ? "Capturing 1 note, " + (total - 1) + " queued" : "Capturing 1 note in background"
    return total ? total + " queued" : ""
  }
  readonly property string cacheRoot: Quickshell.env("XDG_CACHE_HOME") || (Quickshell.env("HOME") + "/.cache")
  readonly property string draftPath: cacheRoot + "/dot/notes-capture-draft.txt"
  readonly property var captureRepositories: {
    var query = captureRepositorySearch.trim().toLowerCase()
    if (!query) return repositories
    return repositories.filter(function(option) {
      return (String(option.label) + " " + String(option.repository)).toLowerCase().indexOf(query) !== -1
    })
  }
  readonly property var createRepositories: {
    var query = createRepositorySearch.trim().toLowerCase()
    var targets = service ? service.targets : []
    if (!query) return targets
    return targets.filter(function(target) {
      return String(target).toLowerCase().indexOf(query) !== -1
    })
  }
  readonly property bool canCapture: !!service && captureInput.text.trim().length > 0
    && captureInput.text.trim().length <= 12000
  readonly property var workspaceNotes: {
    var entries = service?.activeNotes?.entries
    if (!Array.isArray(entries)) return []
    return entries.slice()
      .sort(function(a, b) { return Number(b.mtime || 0) - Number(a.mtime || 0) })
  }
  readonly property var panelRows: buildRows()
  readonly property string backLabel: view === "overview" ? ""
    : (view === "detail" ? "Back to " + (selectedListView === "overview" ? "Notes overview" : (selectedListView === "handoffs" ? "Handoffs" : "Notes"))
    : (view === "notes" || view === "handoffs" || view === "create" || view === "capture" ? "Back to Notes overview" : "Back to note"))
  readonly property var visibleRows: filterController.filteredModel.filter(function(row) { return row.navigation !== true })
  // Each heading and the rows under it, with `start` the flat index of its first entry in visibleRows
  readonly property var sections: {
    var out = []
    var current = null
    for (var i = 0; i < visibleRows.length; i++) {
      var row = visibleRows[i]
      if (row.kind === "heading") {
        current = { heading: row, start: i, rows: [] }
        out.push(current)
      } else {
        if (!current) { current = { heading: null, start: i, rows: [] }; out.push(current) }
        current.rows.push(row)
      }
    }
    return out
  }
  readonly property var navigationRows: filterController.filteredModel.filter(function(row) { return row.navigation === true || row.kind !== "heading" || row.collapsible || row.refreshScope })
  readonly property bool rankedSearchActive: (view === "overview" || view === "notes" || view === "handoffs")
    && filterController.filterText.trim() !== ""

  function open(payloadJson) {
    var initialView = "overview"
    try {
      var payload = JSON.parse(String(payloadJson || "{}"))
      if (payload.view === "capture") initialView = "capture"
    } catch (error) {}
    showView(initialView)
    if (service) service.refresh()
    controller.show()
  }
  function close() { controller.hide() }
  function toggle() { if (opened) close(); else open() }
  function switchPanel(direction) {
    if (bar && typeof bar.switchPanelFrom === "function") return bar.switchPanelFrom(barIdentity, direction)
    return false
  }
  function showView(nextView) {
    if (view !== nextView) previousView = view
    view = nextView
    filterController.reset()
    panelFlick.contentY = 0
    Qt.callLater(function() {
      if (nextView === "edit") editInput.forceActiveFocus()
      else if (nextView === "create") createName.forceActiveFocus()
      else if (nextView === "capture") { refreshCaptureStatus(); captureInput.forceActiveFocus() }
      else filterController.forceActiveFocus()
    })
  }
  function back() {
    if (pendingMutation && (view === "edit" || view === "create" || view === "priority"
        || view === "move" || view === "delete")) return
    if (view === "overview") { close(); return }
    if (view === "detail") { showView(selectedListView); return }
    if (view === "notes" || view === "handoffs" || view === "create" || view === "capture") { showView("overview"); return }
    if (view === "edit") { showView("detail"); return }
    if (view === "agent" || view === "priority" || view === "move" || view === "delete") { showView("detail"); return }
    showView("overview")
  }
  function actionRow(action, label, detail, icon) {
    return { key: "action:" + action, kind: "action", action: action, primaryText: label,
      secondaryText: detail || "", icon: icon || "" }
  }
  function navigationRow(label) {
    return { key: "action:back", kind: "navigation", action: "back", navigation: true, primaryText: label, secondaryText: "" }
  }
  function headingRow(value, count, icon, collapsible, refreshScope) {
    var key = "heading:" + view + ":" + groupMode + ":" + (refreshScope === "workspace" ? "workspace" : value)
    return { key: key, kind: "heading", collapsible: collapsible === true,
      collapsed: collapsedGroups[key] === true,
      primaryText: String(value) + (count === undefined ? "" : " · " + count + (count === 1 ? " note" : " notes")),
      secondaryText: "", icon: icon || "", refreshScope: refreshScope || "" }
  }
  function noteRow(note, index) {
    return { key: "note:" + String(note.filePath || index), kind: "note", value: note,
      primaryText: String(note.name || note.filename || "Untitled"),
      secondaryText: String(note.description || "") }
  }
  function noteGroup(note) {
    if (groupMode === "repo") return String(note.repoSlug || "Unknown repository")
    if (groupMode === "priority") return String(note.priority || "medium")
    return ""
  }
  function uniqueValues(field, nested) {
    var values = []
    var source = service ? service.entries : []
    for (var i = 0; i < source.length; i++) {
      var candidates = nested ? (source[i][field] || []) : [source[i][field]]
      for (var j = 0; j < candidates.length; j++) {
        var value = String(candidates[j] || "")
        if (value && values.indexOf(value) < 0) values.push(value)
      }
    }
    return values.sort()
  }
  function cycle(current, values) {
    var index = values.indexOf(current)
    return values[(index + 1) % values.length]
  }
  function noteBody(content) {
    return String(content || "").replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").replace(/^\r?\n/, "")
  }
  function filteredNotes() {
    var source = service && rankedSearchActive ? service.searchResults : (service ? service.entries : [])
    var handoffs = view === "handoffs"
    var result = source.filter(function(note) {
      var tags = (note.tags || []).map(function(tag) { return String(tag).toLowerCase() })
      var isHandoff = tags.indexOf("handoff") >= 0
      return (!handoffs || isHandoff)
        && (repositoryFilter === "all" || note.repoSlug === repositoryFilter)
        && (tagFilter === "all" || tags.indexOf(tagFilter.toLowerCase()) >= 0)
        && (priorityFilter === "all" || String(note.priority || "medium") === priorityFilter)
    })
    if (rankedSearchActive) return result
    return result.sort(function(a, b) {
      var leftGroup = groupMode === "repo" ? String(a.repoSlug || "")
        : (groupMode === "priority" ? ["critical", "high", "medium", "low"].indexOf(String(a.priority || "medium")) : 0)
      var rightGroup = groupMode === "repo" ? String(b.repoSlug || "")
        : (groupMode === "priority" ? ["critical", "high", "medium", "low"].indexOf(String(b.priority || "medium")) : 0)
      if (leftGroup < rightGroup) return -1
      if (leftGroup > rightGroup) return 1
      var left = sortField === "name" ? String(a.name || a.filename || "").toLowerCase() : Number(a.mtime || 0)
      var right = sortField === "name" ? String(b.name || b.filename || "").toLowerCase() : Number(b.mtime || 0)
      if (left < right) return sortAscending ? -1 : 1
      if (left > right) return sortAscending ? 1 : -1
      return 0
    })
  }
  function buildRows() {
    var rows = []
    if (backLabel) rows.push(navigationRow(backLabel))
    if (view === "overview") {
      if (rankedSearchActive) {
        var overviewNotes = filteredNotes()
        for (var o = 0; o < overviewNotes.length; o++) rows.push(noteRow(overviewNotes[o], o))
      } else {
        if (service?.activeNotes?.attached === true && Array.isArray(service.activeNotes.notePaths)) {
          rows.push(headingRow(service.workspaceContext?.label || "Current workspace", workspaceNotes.length, "", false, "workspace"))
          for (var w = 0; w < workspaceNotes.length; w++) rows.push(noteRow(workspaceNotes[w], w))
        }
        rows.push(headingRow("Actions", undefined, "󰒓"))
        rows.push(actionRow("capture", "Capture note", "Send to the local capture processor", "󰠮"))
        rows.push(actionRow("notes", "All notes", "Browse all notes", "󰠮"))
        rows.push(actionRow("handoffs", "Handoffs", "Browse handoff notes", "󰊢"))
        rows.push(actionRow("new-note", "New note", "Create a repository note", "+"))
        rows.push(actionRow("new-handoff", "New handoff", "Create a handoff note", "+"))
      }
    } else if (view === "notes" || view === "handoffs") {
      rows.push(actionRow("filter-repo", "Repository: " + repositoryFilter, "Enter to cycle", "󰏗"))
      rows.push(actionRow("filter-tag", "Tag: " + tagFilter, "Enter to cycle", ""))
      rows.push(actionRow("filter-priority", "Priority: " + priorityFilter, "Enter to cycle", "!"))
      rows.push(actionRow("sort", "Sort: " + sortField + " " + (sortAscending ? "ascending" : "descending"), "Enter to change", "󰒺"))
      rows.push(actionRow("group", "Group: " + groupMode, "repo, priority, or none", "󰙅"))
      var notes = filteredNotes()
      rows.push(headingRow(view === "handoffs" ? "All handoffs" : "All notes", notes.length, view === "handoffs" ? "󰊢" : "󰠮", false, "all"))
      for (var i = 0; i < notes.length; i++) {
        var group = noteGroup(notes[i])
        if (!rankedSearchActive && group && (i === 0 || group !== noteGroup(notes[i - 1]))) {
          var count = 0
          for (var g = i; g < notes.length && noteGroup(notes[g]) === group; g++) count++
          var heading = headingRow(group, count, groupMode === "repo" ? "" : "!", true)
          rows.push(heading)
          if (heading.collapsed) { i += count - 1; continue }
        }
        rows.push(noteRow(notes[i], i))
      }
    } else if (view === "detail") {
      rows.push(actionRow("edit", "Edit", "Edit in this panel", ""))
      rows.push(actionRow("external", "Open external editor", "Open with nvim", ""))
      rows.push(actionRow("agent", "Open in agent", "Choose an installed agent", "󱚣"))
      rows.push(actionRow("agent-plan", "Plan in agent", "Choose an installed agent", "󱚣"))
      rows.push(actionRow("priority", "Priority", String(selectedNote && selectedNote.priority || "medium"), "!"))
      rows.push(actionRow("move", "Move", "Choose a repository", "󰁔"))
      rows.push(actionRow("delete", "Delete", "Confirmation required", "󰆴"))
    } else if (view === "agent") {
      var agents = service ? service.agents : []
      for (var a = 0; a < agents.length; a++) rows.push(actionRow("agent:" + agents[a].command, agents[a].label, agents[a].command, "󱚣"))
    } else if (view === "priority") {
      var priorities = ["critical", "high", "medium", "low"]
      for (var p = 0; p < priorities.length; p++) rows.push(actionRow("priority:" + priorities[p], priorities[p], "", "!"))
    } else if (view === "move") {
      var targets = service ? service.targets : []
      for (var t = 0; t < targets.length; t++) rows.push(actionRow("move:" + targets[t], String(targets[t]), "", "󰁔"))
    } else if (view === "delete") {
      rows.push(actionRow("cancel", "Cancel", "", ""))
      rows.push(actionRow("confirm-delete", "Delete this note", "This cannot be undone", "󰆴"))
    }
    return rows
  }
  function activate(entry) {
    if (entry.kind === "heading") {
      if (entry.refreshScope) { refreshHeading(entry.refreshScope); return }
      if (!entry.collapsible) return
      var next = Object.assign({}, collapsedGroups)
      next[entry.key] = !entry.collapsed
      collapsedGroups = next
      Qt.callLater(function() {
        filterController.cursorIndex = filterController.indexForKey(entry.key)
        revealTimer.restart()
      })
      return
    }
    if (entry.kind === "note") {
      selectedNote = entry.value
      selectedListView = view
      previousView = view
      if (service) service.readNote(selectedNote)
      showView("detail")
      return
    }
    var action = entry.action
    if (action === "notes" || action === "handoffs" || action === "capture") showView(action)
    else if (action === "new-note" || action === "new-handoff") {
      createKind = action === "new-handoff" ? "handoff" : "note"
      pendingCreateView = createKind === "handoff" ? "handoffs" : "notes"
      clearCreateForm(); showView("create")
    } else if (action === "back" || action === "cancel") back()
    else if (action === "filter-repo") repositoryFilter = cycle(repositoryFilter, ["all"].concat(uniqueValues("repoSlug", false)))
    else if (action === "filter-tag") tagFilter = cycle(tagFilter, ["all"].concat(uniqueValues("tags", true)))
    else if (action === "filter-priority") priorityFilter = cycle(priorityFilter, ["all", "critical", "high", "medium", "low"])
    else if (action === "sort") {
      if (sortField === "modified" && !sortAscending) sortAscending = true
      else if (sortField === "modified") { sortField = "name"; sortAscending = true }
      else if (sortAscending) sortAscending = false
      else { sortField = "modified"; sortAscending = false }
    }
    else if (action === "group") groupMode = cycle(groupMode, ["repo", "priority", "none"])
    else if (action === "edit" && service && !service.reading && service.selectedHash) { editInput.text = service.selectedContent; showView("edit") }
    else if (action === "external" && selectedNote) { service.openExternal(selectedNote.filePath); close() }
    else if (action === "agent" || action === "agent-plan") { agentMode = action === "agent-plan" ? "plan" : "default"; showView("agent") }
    else if (action === "priority" || action === "move" || action === "delete") showView(action)
    else if (action.indexOf("agent:") === 0) { service.openAgent(selectedNote.filePath, action.slice(6), agentMode); close() }
    else if (action.indexOf("priority:") === 0 && !pendingMutation) {
      pendingMutation = "priority"; service.setPriority(selectedNote.filePath, action.slice(9))
    } else if (action.indexOf("move:") === 0 && !pendingMutation) {
      pendingMutation = "move"; service.moveNote(selectedNote.filePath, action.slice(5))
    } else if (action === "confirm-delete" && !pendingMutation) {
      pendingMutation = "delete"; service.deleteNote(selectedNote.filePath)
    }
  }
  function refreshHeading(scope) {
    if (!service) return
    if (scope === "workspace") {
      if (!service.refreshingWorkspace) service.refreshActiveCount(true)
    } else {
      if (service.refreshing || service.searching) return
      service.refresh(true)
      if (rankedSearchActive) {
        searchTimer.stop()
        service.search(filterController.filterText, view === "handoffs" ? "handoff" : "")
      }
    }
  }
  function cursorItem() {
    var selected = filterController.selectedEntry()
    if (!selected) return null
    if (selected.navigation === true) return panelHeader
    var flat = visibleRows.indexOf(selected)
    for (var i = 0; i < sectionRepeater.count; i++) {
      var found = sectionRepeater.itemAt(i)?.itemForIndex(flat)
      if (found) return found
    }
    return null
  }
  function revealCursor() {
    var item = cursorItem()
    if (!item) return
    var point = item.mapToItem(contentColumn, 0, 0)
    if (point.y < panelFlick.contentY) panelFlick.contentY = point.y
    else if (point.y + item.height > panelFlick.contentY + panelFlick.height) panelFlick.contentY = point.y + item.height - panelFlick.height
  }
  function clearCreateForm() {
    createName.text = ""; createDescription.text = ""; createBody.text = ""
    createRepositorySearch = ""; selectedCreateRepository = ""
  }
  function submitCreate() {
    if (!service || pendingMutation || !selectedCreateRepository || !createName.text.trim()) return
    pendingMutation = "create"
    service.createNote(selectedCreateRepository, createKind,
      createName.text.trim(), createDescription.text.trim(), createBody.text)
  }
  function submitEdit() {
    if (!service || pendingMutation || !selectedNote || !service.selectedHash) return
    pendingMutation = "edit"
    service.writeNote(selectedNote.filePath, editInput.text, service.selectedHash)
  }
  function rebindSelectedNote() {
    if (!selectedNote || !service) return
    for (var i = 0; i < service.entries.length; i++) {
      if (service.entries[i].filePath === selectedNote.filePath) {
        selectedNote = service.entries[i]
        return
      }
    }
  }

  Timer { id: revealTimer; interval: 0; onTriggered: root.revealCursor() }
  Shortcut {
    sequence: "Escape"
    context: Qt.ApplicationShortcut
    enabled: root.opened && root.view === "create"
    onActivated: root.back()
  }
  Shortcut {
    sequence: "Ctrl+Return"
    context: Qt.ApplicationShortcut
    enabled: root.opened && (root.view === "create" || root.view === "edit")
    onActivated: if (root.view === "create") root.submitCreate(); else root.submitEdit()
  }
  Shortcut {
    sequence: "Ctrl+Enter"
    context: Qt.ApplicationShortcut
    enabled: root.opened && (root.view === "create" || root.view === "edit")
    onActivated: if (root.view === "create") root.submitCreate(); else root.submitEdit()
  }
  Timer {
    id: searchTimer; interval: 220
    onTriggered: if (root.service && (root.view === "overview" || root.view === "notes" || root.view === "handoffs"))
      root.service.search(filterController.filterText, root.view === "handoffs" ? "handoff" : "")
  }

  Connections {
    target: root.service
    function onEntriesChanged() { root.rebindSelectedNote() }
    function onMutationCompleted(kind, success, result, error) {
      if (kind !== root.pendingMutation) return
      root.pendingMutation = ""
      if (!success) return
      if (kind === "edit") {
        root.awaitingEditRead = true
        root.service.readNote(root.selectedNote)
      } else if (kind === "create") root.showView(root.pendingCreateView)
      else if (kind === "priority") root.showView("detail")
      else if (kind === "move" || kind === "delete") {
        root.selectedNote = null
        root.showView(root.selectedListView)
      }
    }
    function onReadCompleted(success) {
      if (!root.awaitingEditRead) return
      root.awaitingEditRead = false
      if (success) root.showView("detail")
    }
  }

  FileView {
    path: root.cacheRoot + "/dot/notes-capture-repositories.json"
    watchChanges: true; printErrors: false
    onLoaded: {
      try { var value = JSON.parse(text()); root.repositories = Array.isArray(value) ? value : [] }
      catch (error) { root.repositories = [] }
    }
    onFileChanged: reload()
  }
  FileView { id: draftFile; path: root.draftPath; printErrors: false; onLoaded: if (!captureInput.text) captureInput.text = text() }
  Timer { id: draftSaveTimer; interval: 250; onTriggered: draftFile.setText(captureInput.text) }
  function refreshCaptureStatus() { if (service) service.refreshCaptureStatus() }
  function resetCapture() {
    draftSaveTimer.stop(); captureInput.text = ""; draftFile.setText("")
    captureRepositorySearch = ""; selectedCaptureRepository = ""; statusText = ""
  }
  function submitCapture() {
    if (!canCapture) return
    draftSaveTimer.stop()
    service.enqueueCapture(captureInput.text, selectedCaptureRepository)
    statusText = ""
    captureInput.text = ""; draftFile.setText(""); captureInput.forceActiveFocus()
  }
  Connections {
    target: root.service
    function onCaptureCompleted(success, message) { root.statusText = message }
  }
  Timer { interval: 15000; running: root.opened && root.view === "capture"; repeat: true; triggeredOnStart: true; onTriggered: root.refreshCaptureStatus() }

  KeyboardPanel {
    id: panel
    anchorItem: root.anchorItem; owner: root.barIdentity; bar: root.bar; open: root.opened
    focusTarget: root.view === "edit" ? editInput : (root.view === "create" ? createName : (root.view === "capture" ? captureInput : filterController))
    contentWidth: panel.fittedContentWidth(Style.space(560))
    contentHeight: panel.fittedContentHeight(contentColumn.implicitHeight, panel.screenH * 0.8)

    FilterablePanel {
      id: filterController
      anchors.fill: parent
      model: root.panelRows
      navigationModel: root.navigationRows
      bypassFilter: root.rankedSearchActive
      backOnEmptyFilter: true
      keyboardEnabled: root.view !== "edit" && root.view !== "create" && root.view !== "capture"
      onFilterTextChanged: {
        if (root.service) root.service.invalidateSearch(filterText)
        searchTimer.restart()
      }
      onRevealRequested: revealTimer.restart()
      onActivateRequested: function(entry) { root.activate(entry) }
      onBackRequested: root.back()
      onCloseRequested: root.close()
      onRefreshRequested: root.refreshHeading("all")
      onTabRequested: function(direction) { root.switchPanel(direction) }

      PanelFlickable {
        id: panelFlick
        anchors.fill: parent; contentWidth: width; contentHeight: contentColumn.implicitHeight
        clip: true; boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        Column {
          id: contentColumn
          width: panelFlick.width; spacing: Style.space(12)
          PanelHeader {
            id: panelHeader
            look: root.look
            backText: root.backLabel
            backHasCursor: filterController.selectedEntry()?.navigation === true
            onBackHovered: filterController.selectIndex(filterController.indexForKey("action:back"))
            onBackActivated: root.back()
            title: root.view === "overview" ? "Notes" : (root.view === "handoffs" ? "Handoffs" : (root.view === "notes" ? "Notes" : (root.view === "create" ? (root.createKind === "handoff" ? "New handoff" : "New note") : (root.view === "capture" ? "Capture note" : (root.view === "edit" ? "Edit note" : (root.view === "delete" ? "Confirm delete" : (root.selectedNote ? String(root.selectedNote.name || root.selectedNote.filename) : "Notes")))))))
            meta: root.service && root.service.mutating ? "Saving changes" : (root.service ? root.service.mutationMessage : "")
            foreground: root.foreground; fontFamily: root.fontFamily
            iconComponent: Component { Text { text: "󰠮"; color: root.foreground; font.family: root.fontFamily; font.pixelSize: Style.font.title } }
          }

          Text {
            visible: root.view === "overview" || root.view === "notes" || root.view === "handoffs"
            width: parent.width
            text: filterController.filterText
              ? (root.service && root.service.searching ? "SEARCHING · " : "SEARCH · ") + filterController.filterText
              : "TYPE TO SEARCH"
            color: root.look.muted
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
            font.bold: true
            font.letterSpacing: 1.2
          }

          Column {
            visible: root.view !== "edit" && root.view !== "create" && root.view !== "capture"
            width: parent.width; spacing: Style.space(12)
            Repeater {
              id: sectionRepeater; model: root.sections
              PanelCard {
                id: sectionCard
                required property var modelData
                readonly property var section: modelData
                look: root.look
                function itemForIndex(flat) {
                  if (section.heading && flat === section.start) return cardHeading
                  return cardRows.itemAt(flat - section.start - (section.heading ? 1 : 0))
                }
                SectionHeading {
                  id: cardHeading
                  visible: !!sectionCard.section.heading
                  title: sectionCard.section.heading ? sectionCard.section.heading.primaryText : ""
                  readonly property string headingKey: sectionCard.section.heading ? sectionCard.section.heading.key : ""
                  readonly property bool cursorHere: filterController.cursorIndex === filterController.indexForKey(headingKey)
                  icon: sectionCard.section.heading ? sectionCard.section.heading.icon || "" : ""
                  collapsible: !!sectionCard.section.heading && sectionCard.section.heading.collapsible === true
                  expanded: !sectionCard.section.heading || sectionCard.section.heading.collapsed !== true
                  refreshable: !!sectionCard.section.heading && !!sectionCard.section.heading.refreshScope
                  refreshing: root.service && sectionCard.section.heading ? (sectionCard.section.heading.refreshScope === "workspace" ? root.service.refreshingWorkspace : root.service.refreshing || root.service.searching) : false
                  // The cursor marks the heading when it folds, else its refresh button
                  toggleHasCursor: collapsible && cursorHere
                  hasCursor: !collapsible && refreshable && cursorHere
                  foreground: root.foreground
                  fontFamily: root.fontFamily
                  look: root.look
                  onToggleHovered: function(globalPoint) { filterController.hoverKey(headingKey, globalPoint) }
                  onToggleRequested: root.activate(sectionCard.section.heading)
                  onRefreshHovered: filterController.cursorIndex = filterController.indexForKey(headingKey)
                  onRefreshRequested: root.refreshHeading(sectionCard.section.heading.refreshScope)
                }
                Repeater {
                  id: cardRows; model: sectionCard.section.rows
                  PanelRow {
                    required property int index
                    required property var modelData
                    controller: filterController
                    entryKey: modelData.key
                    primaryText: modelData.primaryText
                    secondaryText: modelData.secondaryText
                    icon: modelData.icon || ""
                    showDivider: index > 0
                    foreground: root.foreground
                    fontFamily: root.fontFamily
                    look: root.look
                    onActivated: root.activate(modelData)
                  }
                }
              }
            }
            EmptyState {
              visible: root.visibleRows.length === 0 || !!root.service?.error || ((root.view === "notes" || root.view === "handoffs") && root.filteredNotes().length === 0)
              text: root.service && root.service.error ? root.service.error : "No matching notes"
              foreground: root.foreground; fontFamily: root.fontFamily; look: root.look
              horizontalAlignment: Text.AlignHCenter
            }
          }

          Column {
            visible: root.view === "detail" && root.selectedNote !== null
            width: parent.width; spacing: Style.space(6)
            PanelSeparator { foreground: root.foreground }
            Text { width: parent.width; text: "Repository: " + String(root.selectedNote && root.selectedNote.repoSlug || "") + "\nTags: " + String(root.selectedNote && (root.selectedNote.tags || []).join(", ") || "none") + "\nPriority: " + String(root.selectedNote && root.selectedNote.priority || "medium") + "\nModified: " + new Date(Number(root.selectedNote && root.selectedNote.mtime || 0) * 1000).toLocaleString(); color: root.look.muted; font.family: root.fontFamily; font.pixelSize: Style.font.caption; wrapMode: Text.Wrap }
            Text { width: parent.width; text: root.noteBody(root.service ? root.service.selectedContent : ""); textFormat: Text.MarkdownText; color: root.foreground; linkColor: Commons.Color.accent; font.family: root.fontFamily; font.pixelSize: Style.font.body; wrapMode: Text.Wrap; onLinkActivated: function(link) { Qt.openUrlExternally(link) } }
          }

          Column {
            visible: root.view === "edit"; width: parent.width; spacing: Style.space(8)
            ScrollView { width: parent.width; height: Style.space(390); MultilineTextField { id: editInput; foreground: root.foreground; font.family: root.fontFamily; wrapMode: TextEdit.Wrap; selectByMouse: true; Keys.onEscapePressed: root.back() } }
            Button { radius: height / 2; width: parent.width; text: root.pendingMutation === "edit" ? "Saving" : "Save (Ctrl+Enter)"; enabled: !root.pendingMutation; foreground: root.foreground; fontFamily: root.fontFamily; bordered: true; focusable: true; onClicked: root.submitEdit() }
          }

          Column {
            visible: root.view === "create"; width: parent.width; spacing: Style.space(8)
            TextField { id: createName; width: parent.width; placeholderText: "Name"; color: root.foreground; font.family: root.fontFamily }
            TextField { id: createDescription; width: parent.width; placeholderText: "Description"; color: root.foreground; font.family: root.fontFamily }
            ScrollView { width: parent.width; height: Style.space(260); MultilineTextField { id: createBody; placeholderText: "Markdown content"; foreground: root.foreground; font.family: root.fontFamily; wrapMode: TextEdit.Wrap; Keys.onPressed: function(event) { if ((event.modifiers & Qt.ControlModifier) && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) { root.submitCreate(); event.accepted = true } else if (event.key === Qt.Key_Escape) { root.back(); event.accepted = true } } } }
            Button { radius: height / 2; width: parent.width; text: root.pendingMutation === "create" ? "Creating" : "Create " + (root.createKind === "handoff" ? "handoff" : "note") + " (Ctrl+Enter)"; enabled: !root.pendingMutation && root.selectedCreateRepository !== "" && createName.text.trim() !== ""; foreground: root.foreground; fontFamily: root.fontFamily; bordered: true; focusable: true; onClicked: root.submitCreate() }
            PanelSeparator { foreground: root.foreground }
            TextField { id: createRepositoryFilter; width: parent.width; placeholderText: "Search target repositories"; color: root.foreground; font.family: root.fontFamily; text: root.createRepositorySearch; onTextChanged: root.createRepositorySearch = text }
            PanelCard {
              look: root.look
              SectionHeading { title: "Target repository"; foreground: root.foreground; fontFamily: root.fontFamily; look: root.look }
              Repeater {
                model: root.createRepositories
                PanelRow {
                  required property int index
                  required property var modelData
                  primaryText: String(modelData)
                  showDivider: index > 0
                  foreground: root.foreground; fontFamily: root.fontFamily; look: root.look
                  trailingControl: Component { Text { visible: root.selectedCreateRepository === String(modelData); text: "󰄬"; color: root.foreground; font.family: root.fontFamily; font.pixelSize: Style.font.icon } }
                  onActivated: root.selectedCreateRepository = String(modelData)
                }
              }
            }
          }

          Column {
            visible: root.view === "capture"; width: parent.width; spacing: Style.space(8)
            ScrollView { width: parent.width; height: Style.space(180); MultilineTextField { id: captureInput; placeholderText: "What should be investigated or remembered?"; foreground: root.foreground; font.family: root.fontFamily; wrapMode: TextEdit.Wrap; selectByMouse: true; onTextChanged: draftSaveTimer.restart(); Keys.onPressed: function(event) { if ((event.modifiers & Qt.ControlModifier) && (event.key === Qt.Key_Return || event.key === Qt.Key_Enter)) { root.submitCapture(); event.accepted = true } else if (event.key === Qt.Key_Escape) { root.back(); event.accepted = true } else if (event.key === Qt.Key_Tab || event.key === Qt.Key_Backtab) { captureSend.forceActiveFocus(); event.accepted = true } } } }
            Button { radius: height / 2; id: captureSend; width: parent.width; text: "Send (Ctrl+Enter)"; enabled: root.canCapture; foreground: root.foreground; fontFamily: root.fontFamily; bordered: true; focusable: true; onClicked: root.submitCapture() }
            Button { radius: height / 2; width: parent.width; text: "Clear"; foreground: root.foreground; fontFamily: root.fontFamily; focusable: true; onClicked: root.resetCapture() }
            Text { text: [root.captureAvailable ? root.statusText : "Local processor unavailable. Captures stay queued until it returns.", root.captureQueueText].filter(Boolean).join("\n"); visible: text !== ""; width: parent.width; color: root.captureAvailable ? root.foreground : Commons.Color.urgent; font.family: root.fontFamily; font.pixelSize: Style.font.caption; wrapMode: Text.Wrap }
            PanelSeparator { foreground: root.foreground }
            TextField { id: captureRepositoryFilter; width: parent.width; placeholderText: "Search target repositories"; color: root.foreground; font.family: root.fontFamily; text: root.captureRepositorySearch; onTextChanged: root.captureRepositorySearch = text }
            PanelCard {
              look: root.look
              SectionHeading { title: "Target repository"; foreground: root.foreground; fontFamily: root.fontFamily; look: root.look }
              PanelRow {
                primaryText: "Automatic"
                secondaryText: "Let the processor choose"
                showDivider: false
                foreground: root.foreground; fontFamily: root.fontFamily; look: root.look
                trailingControl: Component { Text { visible: root.selectedCaptureRepository === ""; text: "󰄬"; color: root.foreground; font.family: root.fontFamily; font.pixelSize: Style.font.icon } }
                onActivated: root.selectedCaptureRepository = ""
              }
              Repeater {
                model: root.captureRepositories
                PanelRow {
                  required property var modelData
                  primaryText: String(modelData.label)
                  secondaryText: String(modelData.repository)
                  foreground: root.foreground; fontFamily: root.fontFamily; look: root.look
                  trailingControl: Component { Text { visible: root.selectedCaptureRepository === String(modelData.repository); text: "󰄬"; color: root.foreground; font.family: root.fontFamily; font.pixelSize: Style.font.icon } }
                  onActivated: root.selectedCaptureRepository = String(modelData.repository)
                }
              }
            }
          }
        }
      }
    }
  }
}
