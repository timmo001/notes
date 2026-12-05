import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui

BarWidget {
  id: root
  moduleName: "timmo.notes"

  readonly property bool primaryOnly: setting("primaryOnly", true)
  readonly property string preferredOutput: setting("primaryOutput", "")
  readonly property string currentOutput: {
    var window = root.QsWindow ? root.QsWindow.window : null
    return window && window.screen ? String(window.screen.name || "") : ""
  }
  readonly property string activeOutput: {
    var screens = Quickshell.screens
    for (var i = 0; i < screens.length; i++)
      if (preferredOutput !== "" && screens[i].name === preferredOutput)
        return preferredOutput
    return screens.length > 0 ? String(screens[0].name || "") : ""
  }
  readonly property bool activeInstance: !primaryOnly
    || (currentOutput !== "" && currentOutput === activeOutput)
  readonly property var notesService: bar?.shell?.serviceFor("timmo.notes")
  readonly property string workspaceContextCommand: setting("workspaceContextCommand", "")
  readonly property string workspaceContextFile: setting("workspaceContextFile", "")
  readonly property string workspaceContextRefreshCommand: setting("workspaceContextRefreshCommand", "")
  readonly property bool hasNotes: (notesService?.activeNotes?.count ?? 0) > 0
  // The theme's status colors: no notes as muted, high priority as warning
  readonly property StatusColors status: StatusColors {}
  readonly property color displayColor: {
    if (!hasNotes) return status.muted
    var entries = notesService.activeNotes.entries
    var hasHigh = false
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].priority === "critical") return bar ? bar.urgent : Commons.Color.urgent
      if (entries[i].priority === "high") hasHigh = true
    }
    return hasHigh ? status.warning : (bar ? bar.barForeground : Commons.Color.foreground)
  }
  readonly property bool opened: panelLoader.item ? panelLoader.item.opened === true : false
  readonly property bool popoutSwitchClosing: panelLoader.item
    ? panelLoader.item.popoutSwitchClosing === true : false
  readonly property real openPanelIndicatorWidth: button.labelWidth

  function activeWidget() {
    if (activeInstance) return root
    var items = bar && typeof bar.moduleWidgets === "function"
      ? bar.moduleWidgets(moduleName) : []
    for (var i = 0; i < items.length; i++)
      if (items[i] && items[i].activeInstance === true) return items[i]
    return null
  }

  function open() {
    var widget = activeWidget()
    if (widget && widget !== root) { widget.open(); return }
    if (panelLoader.item) panelLoader.item.open()
  }
  function close() {
    var widget = activeWidget()
    if (widget && widget !== root) { widget.close(); return }
    if (panelLoader.item) panelLoader.item.close()
  }
  function togglePanel() {
    var widget = activeWidget()
    if (widget && widget !== root) { widget.togglePanel(); return }
    if (panelLoader.item) panelLoader.item.toggle()
  }
  function closeForPopoutSwitch() {
    var widget = activeWidget()
    if (widget && widget !== root) { widget.closeForPopoutSwitch(); return }
    if (panelLoader.item) panelLoader.item.closeForPopoutSwitch()
  }
  function injectPanel() {
    if (root.activeInstance && root.notesService) {
      root.notesService.workspaceContextFile = root.workspaceContextFile
      root.notesService.workspaceContextRefreshCommand = root.workspaceContextRefreshCommand
      root.notesService.workspaceContextCommand = root.workspaceContextCommand
    }
    var target = panelLoader.item
    if (!target) return
    target.bar = bar
    target.settings = settings
    target.anchorItem = button
    target.hostWidget = root
    target.service = root.notesService
  }

  readonly property bool shown: activeInstance && (hasNotes || opened)

  visible: shown
  implicitWidth: shown ? button.implicitWidth : 0
  implicitHeight: button.implicitHeight

  onBarChanged: injectPanel()
  onSettingsChanged: injectPanel()
  onNotesServiceChanged: injectPanel()
  onWorkspaceContextCommandChanged: injectPanel()
  onWorkspaceContextFileChanged: injectPanel()
  onWorkspaceContextRefreshCommandChanged: injectPanel()
  onActiveInstanceChanged: injectPanel()

  Loader {
    id: panelLoader
    active: root.activeInstance
    source: Qt.resolvedUrl("Panel.qml")
    visible: false
    onLoaded: { root.injectPanel(); Qt.callLater(root.injectPanel) }
  }

  Loader {
    active: root.activeInstance
    sourceComponent: Component {
      IpcHandler {
        target: "timmo.notes"
        function open(): void { root.open() }
        function close(): void { root.close() }
        function show(): void { root.open() }
        function hide(): void { root.close() }
        function toggle(): void { root.togglePanel() }
        function capture(): void {
          root.open()
          if (panelLoader.item) panelLoader.item.showView("capture")
        }
      }
    }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    fontSize: 10
    text: "󰠮" + (root.hasNotes ? " " + root.notesService.activeNotes.count : "")
    foreground: root.displayColor
    tooltipText: root.notesService?.activeNotes
      ? "Notes: " + root.notesService.activeNotes.count + " (including handoffs)\n" + root.notesService.activeNotes.cwd
      : "Notes"
    horizontalMargin: 6
    onPressed: function(buttonCode) {
      if (buttonCode === Qt.LeftButton) root.togglePanel()
    }
  }
}
