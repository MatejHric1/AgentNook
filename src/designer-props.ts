// The form designer's property panel: which properties and events each kind of control offers
// (grouped the way Visual Studio groups them), how each is edited, and how the chosen value is
// written as C#. Pure helpers, no page in here.

import { COMPONENTS, type Form, ITEM_KINDS, numbers } from "./designer-model";

export type Spec = {
  name: string;
  /** The group it is listed under ("Appearance", "Layout"…). */
  cat: string;
  /**
   * text = a string; raw = any C# expression; pair = two numbers (`new Point(1, 2)`);
   * padding = one or four numbers (`new Padding(3)`).
   */
  editor: "text" | "raw" | "bool" | "number" | "color" | "font" | "anchor" | "enum" | "pair" | "padding";
  /** For enums: the .NET type (`DockStyle`) and its values; for pairs: `Point` or `Size`. */
  type?: string;
  options?: string[];
  /** Types from System.Drawing (the rest live in System.Windows.Forms). */
  drawing?: boolean;
  /** What the control has when the file says nothing. */
  def?: string;
};

const A = "Appearance";
const B = "Behavior";
const L = "Layout";
const D = "Data";
const X = "Accessibility";
const F = "Focus";
const W = "Window style";
const M = "Misc";

const bool = (cat: string, name: string, def = false): Spec => ({ name, cat, editor: "bool", def: String(def) });
const num = (cat: string, name: string, def = "0"): Spec => ({ name, cat, editor: "number", def });
const text = (cat: string, name: string): Spec => ({ name, cat, editor: "text" });
const raw = (cat: string, name: string, def = ""): Spec => ({ name, cat, editor: "raw", def });
const color = (cat: string, name: string): Spec => ({ name, cat, editor: "color" });
const pair = (cat: string, name: string, type: "Point" | "Size", def = "0; 0"): Spec => ({ name, cat, editor: "pair", type, def, drawing: true });
const padding = (cat: string, name: string, def = "0; 0; 0; 0"): Spec => ({ name, cat, editor: "padding", def });
const choice = (cat: string, name: string, type: string, options: string[], def: string, drawing = false): Spec => ({ name, cat, editor: "enum", type, options, def, drawing });

const CONTENT = ["TopLeft", "TopCenter", "TopRight", "MiddleLeft", "MiddleCenter", "MiddleRight", "BottomLeft", "BottomCenter", "BottomRight"];
const CURSORS = ["Default", "Arrow", "Hand", "IBeam", "WaitCursor", "AppStarting", "Cross", "Help", "No", "SizeAll", "SizeNS", "SizeWE", "SizeNESW", "SizeNWSE", "UpArrow", "VSplit", "HSplit"];
const border = (def = "None") => choice(A, "BorderStyle", "BorderStyle", ["None", "FixedSingle", "Fixed3D"], def);
const flat = choice(A, "FlatStyle", "FlatStyle", ["Flat", "Popup", "Standard", "System"], "Standard");
const textAlign = (def: string) => choice(A, "TextAlign", "ContentAlignment", CONTENT, def, true);
const imageAlign = choice(A, "ImageAlign", "ContentAlignment", CONTENT, "MiddleCenter", true);
const horizontal = choice(A, "TextAlign", "HorizontalAlignment", ["Left", "Right", "Center"], "Left");
const autoSize = bool(L, "AutoSize");
const orientation = (def: string) => choice(A, "Orientation", "Orientation", ["Horizontal", "Vertical"], def);
const range = [num(B, "Minimum"), num(B, "Maximum", "100"), num(B, "Value")];

/** What every control on a form has. */
const COMMON: Spec[] = [
  text(X, "AccessibleDescription"),
  text(X, "AccessibleName"),
  choice(X, "AccessibleRole", "AccessibleRole", ["Default", "None", "PushButton", "CheckButton", "RadioButton", "Text", "StaticText", "Grouping", "Pane", "List", "Link"], "Default"),
  color(A, "BackColor"),
  choice(A, "BackgroundImageLayout", "ImageLayout", ["None", "Tile", "Center", "Stretch", "Zoom"], "Tile"),
  choice(A, "Cursor", "Cursors", CURSORS, "Default"),
  { name: "Font", cat: A, editor: "font" },
  color(A, "ForeColor"),
  choice(A, "RightToLeft", "RightToLeft", ["No", "Yes", "Inherit"], "No"),
  text(A, "Text"),
  bool(A, "UseWaitCursor"),
  bool(B, "AllowDrop"),
  raw(B, "ContextMenuStrip", "(none)"),
  bool(B, "Enabled", true),
  num(B, "TabIndex"),
  bool(B, "TabStop", true),
  bool(B, "Visible", true),
  raw(D, "Tag"),
  bool(F, "CausesValidation", true),
  { name: "Anchor", cat: L, editor: "anchor" },
  choice(L, "Dock", "DockStyle", ["None", "Top", "Bottom", "Left", "Right", "Fill"], "None"),
  pair(L, "Location", "Point"),
  padding(L, "Margin", "3; 3; 3; 3"),
  pair(L, "MaximumSize", "Size"),
  pair(L, "MinimumSize", "Size"),
  padding(L, "Padding"),
  pair(L, "Size", "Size"),
];

const BUTTON: Spec[] = [
  flat,
  imageAlign,
  textAlign("MiddleCenter"),
  choice(A, "TextImageRelation", "TextImageRelation", ["Overlay", "ImageAboveText", "TextAboveImage", "ImageBeforeText", "TextBeforeImage"], "Overlay"),
  bool(A, "UseMnemonic", true),
  bool(A, "UseVisualStyleBackColor", true),
  bool(B, "AutoEllipsis"),
  choice(B, "DialogResult", "DialogResult", ["None", "OK", "Cancel", "Abort", "Retry", "Ignore", "Yes", "No"], "None"),
  bool(B, "UseCompatibleTextRendering"),
  autoSize,
  choice(L, "AutoSizeMode", "AutoSizeMode", ["GrowOnly", "GrowAndShrink"], "GrowOnly"),
];
const CHECK: Spec[] = [
  choice(A, "Appearance", "Appearance", ["Normal", "Button"], "Normal"),
  choice(A, "CheckAlign", "ContentAlignment", CONTENT, "MiddleLeft", true),
  bool(A, "Checked"),
  flat,
  textAlign("MiddleLeft"),
  bool(A, "UseVisualStyleBackColor", true),
  bool(B, "AutoCheck", true),
  autoSize,
];
const TEXTBOX: Spec[] = [
  border("Fixed3D"),
  text(A, "PlaceholderText"),
  choice(A, "ScrollBars", "ScrollBars", ["None", "Horizontal", "Vertical", "Both"], "None"),
  horizontal,
  bool(B, "AcceptsReturn"),
  bool(B, "AcceptsTab"),
  choice(B, "CharacterCasing", "CharacterCasing", ["Normal", "Upper", "Lower"], "Normal"),
  num(B, "MaxLength", "32767"),
  bool(B, "Multiline"),
  raw(B, "PasswordChar", "'\\0'"),
  bool(B, "ReadOnly"),
  bool(B, "UseSystemPasswordChar"),
  bool(B, "WordWrap", true),
];
const LIST: Spec[] = [border("Fixed3D"), bool(B, "Sorted"), choice(B, "SelectionMode", "SelectionMode", ["None", "One", "MultiSimple", "MultiExtended"], "One"), num(B, "ItemHeight", "20"), bool(L, "IntegralHeight", true)];
const SCROLL: Spec[] = [...range, num(B, "LargeChange", "10"), num(B, "SmallChange", "1")];
const PANEL: Spec[] = [border(), bool(L, "AutoScroll"), autoSize];
const STRIP: Spec[] = [
  choice(A, "RenderMode", "ToolStripRenderMode", ["System", "Professional", "ManagerRenderMode"], "ManagerRenderMode"),
  choice(A, "GripStyle", "ToolStripGripStyle", ["Hidden", "Visible"], "Hidden"),
  raw(L, "ImageScalingSize", "new Size(20, 20)"),
  bool(B, "ShowItemToolTips"),
];
const ITEM: Spec[] = [
  text(A, "Text"),
  color(A, "BackColor"),
  color(A, "ForeColor"),
  { name: "Font", cat: A, editor: "font" },
  choice(A, "DisplayStyle", "ToolStripItemDisplayStyle", ["None", "Text", "Image", "ImageAndText"], "ImageAndText"),
  choice(A, "TextAlign", "ContentAlignment", CONTENT, "MiddleCenter", true),
  text(A, "ToolTipText"),
  bool(B, "Enabled", true),
  bool(B, "Visible", true),
  bool(B, "AutoSize", true),
  choice(L, "Alignment", "ToolStripItemAlignment", ["Left", "Right"], "Left"),
  pair(L, "Size", "Size", "180; 22"),
  raw(D, "Tag"),
];
const FILE_DIALOG: Spec[] = [text(A, "Title"), text(B, "Filter"), num(B, "FilterIndex", "1"), text(D, "FileName"), text(D, "InitialDirectory"), text(B, "DefaultExt"), bool(B, "AddExtension", true), bool(B, "CheckPathExists", true), bool(B, "RestoreDirectory")];

const BY_KIND: Record<string, Spec[]> = {
  Button: BUTTON,
  Label: [border(), flat, imageAlign, textAlign("TopLeft"), bool(A, "UseMnemonic", true), bool(B, "AutoEllipsis"), autoSize],
  LinkLabel: [color(A, "LinkColor"), color(A, "ActiveLinkColor"), color(A, "VisitedLinkColor"), choice(B, "LinkBehavior", "LinkBehavior", ["SystemDefault", "AlwaysUnderline", "HoverUnderline", "NeverUnderline"], "SystemDefault"), bool(B, "LinkVisited"), textAlign("TopLeft"), autoSize],
  TextBox: TEXTBOX,
  MaskedTextBox: [border("Fixed3D"), text(B, "Mask"), raw(A, "PromptChar", "'_'"), horizontal, bool(B, "ReadOnly"), bool(B, "UseSystemPasswordChar"), bool(B, "HidePromptOnLeave")],
  RichTextBox: [border("Fixed3D"), choice(A, "ScrollBars", "RichTextBoxScrollBars", ["None", "Horizontal", "Vertical", "Both", "ForcedHorizontal", "ForcedVertical", "ForcedBoth"], "Both"), bool(B, "ReadOnly"), bool(B, "WordWrap", true), bool(B, "AcceptsTab"), bool(B, "DetectUrls", true), num(B, "MaxLength", "2147483647"), bool(B, "Multiline", true)],
  CheckBox: [...CHECK, bool(B, "ThreeState"), choice(A, "CheckState", "CheckState", ["Unchecked", "Checked", "Indeterminate"], "Unchecked")],
  RadioButton: CHECK,
  ComboBox: [choice(A, "DropDownStyle", "ComboBoxStyle", ["Simple", "DropDown", "DropDownList"], "DropDown"), flat, bool(B, "Sorted"), num(B, "MaxDropDownItems", "8"), num(B, "DropDownWidth", "151"), num(B, "MaxLength"), bool(B, "FormattingEnabled"), choice(B, "AutoCompleteMode", "AutoCompleteMode", ["None", "Suggest", "Append", "SuggestAppend"], "None"), choice(B, "AutoCompleteSource", "AutoCompleteSource", ["None", "ListItems", "FileSystem", "HistoryList", "AllUrl", "CustomSource"], "None"), raw(D, "DataSource", "(none)"), text(D, "DisplayMember"), text(D, "ValueMember")],
  ListBox: [...LIST, bool(B, "MultiColumn"), bool(B, "HorizontalScrollbar"), raw(D, "DataSource", "(none)"), text(D, "DisplayMember")],
  CheckedListBox: [...LIST, bool(B, "CheckOnClick"), bool(B, "MultiColumn")],
  ListView: [border("Fixed3D"), choice(A, "View", "View", ["LargeIcon", "Details", "SmallIcon", "List", "Tile"], "LargeIcon"), bool(A, "CheckBoxes"), bool(A, "FullRowSelect"), bool(A, "GridLines"), choice(B, "HeaderStyle", "ColumnHeaderStyle", ["None", "Nonclickable", "Clickable"], "Clickable"), bool(B, "MultiSelect", true), bool(B, "LabelEdit"), bool(B, "HideSelection"), choice(B, "Sorting", "SortOrder", ["None", "Ascending", "Descending"], "None")],
  TreeView: [border("Fixed3D"), bool(A, "CheckBoxes"), bool(A, "FullRowSelect"), bool(A, "ShowLines", true), bool(A, "ShowPlusMinus", true), bool(A, "ShowRootLines", true), bool(B, "HideSelection", true), bool(B, "LabelEdit"), num(B, "Indent", "19"), num(B, "ItemHeight", "20")],
  DataGridView: [color(A, "BackgroundColor"), border("FixedSingle"), color(A, "GridColor"), bool(A, "ColumnHeadersVisible", true), bool(A, "RowHeadersVisible", true), bool(B, "AllowUserToAddRows", true), bool(B, "AllowUserToDeleteRows", true), bool(B, "AllowUserToOrderColumns"), bool(B, "AllowUserToResizeColumns", true), bool(B, "AllowUserToResizeRows", true), bool(B, "MultiSelect", true), bool(B, "ReadOnly"), choice(B, "SelectionMode", "DataGridViewSelectionMode", ["CellSelect", "FullRowSelect", "FullColumnSelect", "RowHeaderSelect", "ColumnHeaderSelect"], "RowHeaderSelect"), choice(B, "EditMode", "DataGridViewEditMode", ["EditOnEnter", "EditOnKeystroke", "EditOnKeystrokeOrF2", "EditOnF2", "EditProgrammatically"], "EditOnKeystrokeOrF2"), choice(L, "AutoSizeColumnsMode", "DataGridViewAutoSizeColumnsMode", ["None", "ColumnHeader", "AllCells", "AllCellsExceptHeader", "DisplayedCells", "DisplayedCellsExceptHeader", "Fill"], "None"), choice(L, "AutoSizeRowsMode", "DataGridViewAutoSizeRowsMode", ["None", "AllHeaders", "AllCells", "DisplayedCells"], "None"), choice(L, "ColumnHeadersHeightSizeMode", "DataGridViewColumnHeadersHeightSizeMode", ["EnableResizing", "DisableResizing", "AutoSize"], "EnableResizing"), num(L, "RowHeadersWidth", "41"), raw(D, "DataSource", "(none)"), bool(D, "AutoGenerateColumns", true)],
  PictureBox: [border(), choice(B, "SizeMode", "PictureBoxSizeMode", ["Normal", "StretchImage", "AutoSize", "CenterImage", "Zoom"], "Normal"), raw(A, "Image", "(none)"), text(A, "ImageLocation")],
  ProgressBar: [...range, num(B, "Step", "10"), choice(B, "Style", "ProgressBarStyle", ["Blocks", "Continuous", "Marquee"], "Blocks"), num(B, "MarqueeAnimationSpeed", "100")],
  TrackBar: [...range.map((spec) => (spec.name === "Maximum" ? { ...spec, def: "10" } : spec)), num(B, "TickFrequency", "1"), choice(A, "TickStyle", "TickStyle", ["None", "TopLeft", "BottomRight", "Both"], "BottomRight"), orientation("Horizontal"), num(B, "LargeChange", "5"), num(B, "SmallChange", "1")],
  HScrollBar: SCROLL,
  VScrollBar: SCROLL,
  NumericUpDown: [border("Fixed3D"), raw(D, "Minimum", "0"), raw(D, "Maximum", "100"), raw(D, "Value", "0"), raw(D, "Increment", "1"), num(D, "DecimalPlaces"), bool(D, "ThousandsSeparator"), bool(A, "Hexadecimal"), horizontal, bool(B, "ReadOnly"), bool(B, "InterceptArrowKeys", true)],
  DomainUpDown: [border("Fixed3D"), bool(B, "ReadOnly"), bool(B, "Sorted"), bool(B, "Wrap"), horizontal],
  DateTimePicker: [choice(A, "Format", "DateTimePickerFormat", ["Long", "Short", "Time", "Custom"], "Long"), text(B, "CustomFormat"), bool(A, "ShowCheckBox"), bool(A, "ShowUpDown"), bool(B, "Checked", true), raw(B, "MinDate"), raw(B, "MaxDate"), raw(B, "Value")],
  MonthCalendar: [bool(A, "ShowToday", true), bool(A, "ShowTodayCircle", true), bool(A, "ShowWeekNumbers"), num(B, "MaxSelectionCount", "7"), choice(B, "FirstDayOfWeek", "Day", ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Default"], "Default")],
  GroupBox: [flat, autoSize],
  Panel: PANEL,
  FlowLayoutPanel: [...PANEL, choice(L, "FlowDirection", "FlowDirection", ["LeftToRight", "TopDown", "RightToLeft", "BottomUp"], "LeftToRight"), bool(L, "WrapContents", true)],
  TableLayoutPanel: [...PANEL, num(L, "ColumnCount", "2"), num(L, "RowCount", "2"), choice(A, "CellBorderStyle", "TableLayoutPanelCellBorderStyle", ["None", "Single", "Inset", "InsetDouble", "Outset", "OutsetDouble", "OutsetPartial"], "None"), choice(L, "GrowStyle", "TableLayoutPanelGrowStyle", ["FixedSize", "AddRows", "AddColumns"], "AddRows")],
  SplitContainer: [border(), orientation("Vertical"), num(L, "SplitterDistance", "50"), num(L, "SplitterWidth", "4"), choice(L, "FixedPanel", "FixedPanel", ["None", "Panel1", "Panel2"], "None"), bool(B, "IsSplitterFixed"), num(L, "Panel1MinSize", "25"), num(L, "Panel2MinSize", "25"), bool(L, "Panel1Collapsed"), bool(L, "Panel2Collapsed")],
  Splitter: [border(), num(L, "MinSize", "25"), num(L, "MinExtra", "25")],
  TabControl: [choice(A, "Alignment", "TabAlignment", ["Top", "Bottom", "Left", "Right"], "Top"), choice(A, "Appearance", "TabAppearance", ["Normal", "Buttons", "FlatButtons"], "Normal"), bool(B, "Multiline"), bool(B, "HotTrack"), num(B, "SelectedIndex"), choice(B, "SizeMode", "TabSizeMode", ["Normal", "FillToRight", "Fixed"], "Normal"), bool(B, "ShowToolTips")],
  TabPage: [border(), text(A, "ToolTipText"), bool(A, "UseVisualStyleBackColor"), bool(L, "AutoScroll")],
  PropertyGrid: [bool(A, "HelpVisible", true), bool(A, "ToolbarVisible", true), choice(A, "PropertySort", "PropertySort", ["NoSort", "Alphabetical", "Categorized", "CategorizedAlphabetical"], "CategorizedAlphabetical"), raw(B, "SelectedObject", "(none)")],
  MenuStrip: STRIP,
  ToolStrip: STRIP,
  StatusStrip: [...STRIP, bool(A, "SizingGrip", true)],

  // Entries of menus and tool bars: they are not controls, so they do not get COMMON.
  ToolStripMenuItem: [...ITEM, bool(A, "Checked"), bool(B, "CheckOnClick"), choice(A, "CheckState", "CheckState", ["Unchecked", "Checked", "Indeterminate"], "Unchecked"), raw(M, "ShortcutKeys", "Keys.None"), text(M, "ShortcutKeyDisplayString"), bool(M, "ShowShortcutKeys", true)],
  ToolStripButton: [...ITEM, bool(A, "Checked"), bool(B, "CheckOnClick"), raw(A, "Image", "(none)")],
  ToolStripStatusLabel: [...ITEM, bool(L, "Spring"), choice(A, "BorderSides", "ToolStripStatusLabelBorderSides", ["None", "Left", "Top", "Right", "Bottom", "All"], "None"), bool(B, "IsLink")],
  ToolStripLabel: [...ITEM, bool(B, "IsLink")],
  ToolStripSeparator: [bool(B, "Visible", true)],

  // Components and dialogs (the tray below the form).
  Timer: [bool(B, "Enabled"), num(B, "Interval", "100"), raw(D, "Tag")],
  ToolTip: [bool(B, "Active", true), num(M, "AutoPopDelay", "5000"), num(M, "InitialDelay", "500"), num(M, "ReshowDelay", "100"), bool(M, "IsBalloon"), bool(M, "ShowAlways"), text(M, "ToolTipTitle"), choice(M, "ToolTipIcon", "ToolTipIcon", ["None", "Info", "Warning", "Error"], "None"), color(A, "BackColor"), color(A, "ForeColor")],
  ErrorProvider: [num(B, "BlinkRate", "250"), choice(B, "BlinkStyle", "ErrorBlinkStyle", ["BlinkIfDifferentError", "AlwaysBlink", "NeverBlink"], "BlinkIfDifferentError"), raw(D, "ContainerControl", "(none)")],
  NotifyIcon: [text(A, "Text"), bool(B, "Visible"), raw(A, "Icon", "(none)"), raw(B, "ContextMenuStrip", "(none)"), text(A, "BalloonTipText"), text(A, "BalloonTipTitle"), choice(A, "BalloonTipIcon", "ToolTipIcon", ["None", "Info", "Warning", "Error"], "None")],
  ImageList: [raw(A, "ImageSize", "new Size(16, 16)"), choice(A, "ColorDepth", "ColorDepth", ["Depth4Bit", "Depth8Bit", "Depth16Bit", "Depth24Bit", "Depth32Bit"], "Depth32Bit"), color(B, "TransparentColor")],
  ContextMenuStrip: STRIP,
  BindingSource: [raw(D, "DataSource", "(none)"), text(D, "DataMember"), text(D, "Filter"), text(D, "Sort"), bool(B, "AllowNew", true)],
  OpenFileDialog: [...FILE_DIALOG, bool(B, "Multiselect"), bool(B, "CheckFileExists", true), bool(B, "ReadOnlyChecked"), bool(B, "ShowReadOnly")],
  SaveFileDialog: [...FILE_DIALOG, bool(B, "OverwritePrompt", true), bool(B, "CreatePrompt")],
  FolderBrowserDialog: [text(A, "Description"), text(D, "SelectedPath"), bool(B, "ShowNewFolderButton", true), bool(B, "UseDescriptionForTitle")],
  ColorDialog: [bool(B, "AllowFullOpen", true), bool(B, "AnyColor"), bool(B, "FullOpen"), bool(B, "SolidColorOnly"), color(D, "Color")],
  FontDialog: [bool(B, "ShowColor"), bool(B, "ShowEffects", true), bool(B, "FontMustExist"), num(B, "MinSize"), num(B, "MaxSize"), color(D, "Color")],
  PrintDialog: [bool(B, "AllowSomePages"), bool(B, "AllowSelection"), bool(B, "AllowPrintToFile", true), raw(D, "Document", "(none)"), bool(B, "UseEXDialog")],
  PrintDocument: [text(M, "DocumentName")],
  PrintPreviewDialog: [raw(D, "Document", "(none)"), bool(B, "UseAntiAlias")],
  PageSetupDialog: [raw(D, "Document", "(none)"), bool(B, "AllowMargins", true), bool(B, "AllowOrientation", true), bool(B, "AllowPaper", true)],
  FileSystemWatcher: [text(M, "Path"), text(M, "Filter"), bool(M, "EnableRaisingEvents"), bool(M, "IncludeSubdirectories")],
  HelpProvider: [text(M, "HelpNamespace")],
};

const FORM: Spec[] = [
  text(X, "AccessibleDescription"),
  text(X, "AccessibleName"),
  color(A, "BackColor"),
  choice(A, "BackgroundImageLayout", "ImageLayout", ["None", "Tile", "Center", "Stretch", "Zoom"], "Tile"),
  choice(A, "Cursor", "Cursors", CURSORS, "Default"),
  { name: "Font", cat: A, editor: "font" },
  color(A, "ForeColor"),
  choice(A, "FormBorderStyle", "FormBorderStyle", ["None", "FixedSingle", "Fixed3D", "FixedDialog", "Sizable", "FixedToolWindow", "SizableToolWindow"], "Sizable"),
  choice(A, "RightToLeft", "RightToLeft", ["No", "Yes", "Inherit"], "No"),
  text(A, "Text"),
  bool(A, "UseWaitCursor"),
  bool(B, "AllowDrop"),
  raw(B, "ContextMenuStrip", "(none)"),
  bool(B, "DoubleBuffered"),
  bool(B, "Enabled", true),
  raw(D, "Tag"),
  bool(F, "CausesValidation", true),
  bool(L, "AutoScroll"),
  bool(L, "AutoSize"),
  choice(L, "AutoSizeMode", "AutoSizeMode", ["GrowOnly", "GrowAndShrink"], "GrowOnly"),
  pair(L, "ClientSize", "Size", "800; 450"),
  pair(L, "MaximumSize", "Size"),
  pair(L, "MinimumSize", "Size"),
  padding(L, "Padding"),
  choice(L, "StartPosition", "FormStartPosition", ["Manual", "CenterScreen", "WindowsDefaultLocation", "WindowsDefaultBounds", "CenterParent"], "WindowsDefaultLocation"),
  choice(L, "WindowState", "FormWindowState", ["Normal", "Minimized", "Maximized"], "Normal"),
  raw(M, "AcceptButton", "(none)"),
  raw(M, "CancelButton", "(none)"),
  bool(M, "KeyPreview"),
  bool(W, "ControlBox", true),
  bool(W, "HelpButton"),
  bool(W, "IsMdiContainer"),
  raw(W, "MainMenuStrip", "(none)"),
  bool(W, "MaximizeBox", true),
  bool(W, "MinimizeBox", true),
  raw(W, "Opacity", "1D"),
  bool(W, "ShowIcon", true),
  bool(W, "ShowInTaskbar", true),
  choice(W, "SizeGripStyle", "SizeGripStyle", ["Auto", "Show", "Hide"], "Auto"),
  bool(W, "TopMost"),
  color(W, "TransparencyKey"),
];

/** Entries and components are not controls: they have only what is listed for their kind. */
const isControl = (kind: string) => !ITEM_KINDS.has(kind) && !(kind in COMPONENTS);

/** The properties offered for `kind` ("" = the form itself). A kind's own ones win over the common ones. */
export function specsFor(kind: string): Spec[] {
  if (kind === "") return FORM;
  const own = BY_KIND[kind] ?? [];
  if (!isControl(kind)) return own;
  const names = new Set(own.map((spec) => spec.name));
  return [...own, ...COMMON.filter((spec) => !names.has(spec.name))];
}

/** The order the groups are shown in. */
export const CATEGORIES = [X, A, B, D, F, L, M, W];

/** Properties the designer writes itself and that are better left alone. */
export const HIDDEN = new Set(["Name", "AutoScaleDimensions", "AutoScaleMode"]);

// --- Events ---

const CONTROL_EVENTS: [string, string[]][] = [
  ["Action", ["Click", "DoubleClick", "MouseClick", "MouseDoubleClick"]],
  ["Appearance", ["Paint"]],
  ["Drag Drop", ["DragDrop", "DragEnter", "DragLeave", "DragOver"]],
  ["Focus", ["Enter", "Leave", "Validated", "Validating"]],
  ["Key", ["KeyDown", "KeyPress", "KeyUp", "PreviewKeyDown"]],
  ["Layout", ["Layout", "Move", "Resize"]],
  ["Mouse", ["MouseDown", "MouseEnter", "MouseHover", "MouseLeave", "MouseMove", "MouseUp", "MouseWheel"]],
  ["Property Changed", ["BackColorChanged", "EnabledChanged", "FontChanged", "ForeColorChanged", "LocationChanged", "SizeChanged", "TextChanged", "VisibleChanged"]],
];
const FORM_EVENTS: [string, string[]][] = [["Behavior", ["Load", "Shown", "Activated", "Deactivate", "FormClosing", "FormClosed"]], ...CONTROL_EVENTS];
const ITEM_EVENTS: [string, string[]][] = [["Action", ["Click", "DoubleClick"]], ["Mouse", ["MouseDown", "MouseEnter", "MouseLeave", "MouseMove", "MouseUp"]], ["Property Changed", ["CheckedChanged", "EnabledChanged", "TextChanged", "VisibleChanged"]]];
/** What a kind has besides the common ones (listed first, under "Action"). */
const OWN_EVENTS: Record<string, string[]> = {
  CheckBox: ["CheckedChanged", "CheckStateChanged"], RadioButton: ["CheckedChanged"],
  ComboBox: ["SelectedIndexChanged", "SelectedValueChanged", "DropDown", "DropDownClosed"], ListBox: ["SelectedIndexChanged", "SelectedValueChanged"],
  CheckedListBox: ["SelectedIndexChanged", "ItemCheck"], ListView: ["SelectedIndexChanged", "ItemSelectionChanged", "ColumnClick"],
  TreeView: ["AfterSelect", "NodeMouseDoubleClick"], DataGridView: ["CellContentClick", "CellClick", "CellDoubleClick", "CellValueChanged", "SelectionChanged"],
  NumericUpDown: ["ValueChanged"], DateTimePicker: ["ValueChanged"], TrackBar: ["ValueChanged"], HScrollBar: ["ValueChanged", "Scroll"], VScrollBar: ["ValueChanged", "Scroll"],
  MonthCalendar: ["DateChanged", "DateSelected"], LinkLabel: ["LinkClicked"], TabControl: ["SelectedIndexChanged", "Selecting"], DomainUpDown: ["SelectedItemChanged"],
  SplitContainer: ["SplitterMoved"], MenuStrip: ["ItemClicked"], ToolStrip: ["ItemClicked"], StatusStrip: ["ItemClicked"],
};
const COMPONENT_EVENTS: Record<string, string[]> = {
  Timer: ["Tick"], OpenFileDialog: ["FileOk", "HelpRequest"], SaveFileDialog: ["FileOk", "HelpRequest"], FolderBrowserDialog: ["HelpRequest"],
  ColorDialog: ["HelpRequest"], FontDialog: ["Apply", "HelpRequest"], NotifyIcon: ["Click", "DoubleClick", "MouseClick", "MouseDoubleClick", "BalloonTipClicked"],
  ContextMenuStrip: ["Opening", "Closed", "ItemClicked"], ToolTip: ["Popup"], ErrorProvider: ["RightToLeftChanged"], BindingSource: ["CurrentChanged", "PositionChanged", "ListChanged"],
  FileSystemWatcher: ["Changed", "Created", "Deleted", "Renamed"], PrintDocument: ["PrintPage", "BeginPrint", "EndPrint"],
};

/** The events of a kind, by group ("" = the form). */
export function eventsFor(kind: string): [string, string[]][] {
  if (kind === "") return FORM_EVENTS;
  if (kind in COMPONENTS) return [["Action", COMPONENT_EVENTS[kind] ?? []]];
  if (ITEM_KINDS.has(kind)) return ITEM_EVENTS;
  const own = OWN_EVENTS[kind] ?? [];
  return CONTROL_EVENTS.map(([cat, names]) => [cat, cat === "Action" ? [...own, ...names] : names]);
}

// --- Reading and writing the values ---

const forms = (form: Form) => (form.qualified ? "System.Windows.Forms." : "");
const drawing = (form: Form) => (form.qualified ? "System.Drawing." : "");

/** `DockStyle.Fill` → "Fill" (the last name of the expression). */
export const enumOption = (value: string) => /(\w+)\s*$/.exec(value)?.[1] ?? "";

export const enumExpr = (form: Form, spec: Spec, option: string) => `${spec.drawing ? drawing(form) : forms(form)}${spec.type}.${option}`;

/** "#3b82f6" → `Color.FromArgb(59, 130, 246)`. */
export function colorExpr(form: Form, hex: string): string {
  const n = parseInt(hex.replace("#", ""), 16);
  return `${drawing(form)}Color.FromArgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

/** "20; 60" (or "20, 60") → `new Point(20, 60)`; null when it is not two numbers. */
export function pairExpr(form: Form, spec: Spec, typed: string): string | null {
  const n = numbers(typed);
  return n.length === 2 ? `new ${drawing(form)}${spec.type}(${Math.round(n[0])}, ${Math.round(n[1])})` : null;
}

/** "3" → `new Padding(3)`; "1; 2; 3; 4" → `new Padding(1, 2, 3, 4)`; null for anything else. */
export function paddingExpr(form: Form, typed: string): string | null {
  const n = numbers(typed).map(Math.round);
  if (n.length !== 1 && n.length !== 4) return null;
  return `new ${forms(form)}Padding(${n.length === 4 && n.every((v) => v === n[0]) ? n[0] : n.join(", ")})`;
}

/** How a pair or a padding is shown: `new Padding(3)` → "3; 3; 3; 3", `new Size(1, 2)` → "1; 2". */
export function shownNumbers(spec: Spec, value: string | undefined): string {
  if (!value) return spec.def ?? "";
  const n = numbers(value);
  if (spec.editor === "padding" && n.length === 1) return Array(4).fill(n[0]).join("; ");
  return n.join("; ");
}

export type FontValue = { family: string; size: number; bold: boolean; italic: boolean };

/** `new Font("Segoe UI", 12F, FontStyle.Bold)` → its parts (defaults when there is no value). */
export function parseFont(value: string | undefined): FontValue {
  const family = /"([^"]*)"/.exec(value ?? "")?.[1] ?? "Segoe UI";
  const size = numbers((value ?? "").replace(/"[^"]*"/, ""))[0] ?? 9;
  return { family, size, bold: /FontStyle\.Bold/.test(value ?? ""), italic: /FontStyle\.Italic/.test(value ?? "") };
}

export function fontExpr(form: Form, font: FontValue): string {
  const styles = [font.bold && "Bold", font.italic && "Italic"].filter(Boolean).map((style) => `${drawing(form)}FontStyle.${style}`);
  return `new ${drawing(form)}Font("${font.family.replace(/["\\]/g, "")}", ${font.size}F${styles.length ? `, ${styles.join(" | ")}` : ""})`;
}

export const SIDES = ["Top", "Bottom", "Left", "Right"];

/** The sides a control is anchored to; without a value WinForms uses Top and Left. */
export function parseAnchor(value: string | undefined): string[] {
  if (!value) return ["Top", "Left"];
  return SIDES.filter((side) => new RegExp(`AnchorStyles\\.${side}\\b`).test(value));
}

export function anchorExpr(form: Form, sides: string[]): string {
  const picked = SIDES.filter((side) => sides.includes(side));
  return (picked.length ? picked : ["None"]).map((side) => `${forms(form)}AnchorStyles.${side}`).join(" | ");
}
