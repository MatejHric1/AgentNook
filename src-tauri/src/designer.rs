//! Reads a WinForms `*.Designer.cs` file for the built-in form designer.
//!
//! Visual Studio writes a form as plain C# statements inside `InitializeComponent()`:
//! which controls exist, their properties, and which control sits inside which. Those
//! statements follow a strict pattern, so we can read them line by line without a real C#
//! parser. The window draws the form from the result and, when a control is moved, rewrites
//! the matching line in the editor – that is why every property remembers its line.

use serde::Serialize;

/// One property assignment, e.g. `button1.Location = new Point(12, 34);`.
#[derive(Serialize, Debug, PartialEq)]
pub struct Prop {
    pub name: String,
    /// The right-hand side exactly as written (without the semicolon).
    pub value: String,
    /// The first and the last line of the statement (counted from 0).
    pub line: usize,
    pub end: usize,
}

/// One control (or component) created in `InitializeComponent`.
#[derive(Serialize, Debug, PartialEq)]
pub struct Control {
    pub name: String,
    /// The class without its namespace, e.g. `Button`.
    pub kind: String,
    /// The class as it is written in the file, e.g. `System.Windows.Forms.Button` or
    /// `Guna.UI2.WinForms.Guna2Button` – what a second control of this kind must be created as.
    pub class: String,
    /// The control it was added to; empty = directly on the form; `None` = added nowhere
    /// (a timer, a menu item… – things that are not drawn as a box on the form).
    pub parent: Option<String>,
    pub props: Vec<Prop>,
    /// Names listed in its `Items.AddRange(...)` – the entries of a menu or a tool bar.
    pub items: Vec<String>,
    /// The line of its last statement: a new property is inserted right after it.
    pub last_line: usize,
    /// Event handlers: `button1.Click += button1_Click;` → name "Click", value "button1_Click".
    pub events: Vec<Prop>,
    /// Every statement that belongs to this control (first and last line of each) – what has
    /// to go when the control is deleted.
    pub lines: Vec<(usize, usize)>,
    /// The first line of its block of properties (a child's `Controls.Add` goes right there).
    pub block_line: Option<usize>,
    /// The first `Controls.Add` of this control – a new child is put in front of it.
    pub add_line: Option<usize>,
    /// The line that declares it (`private Button button1;`).
    pub field_line: Option<usize>,
    /// Its turn among the `Controls.Add` calls: the one added first lies on top of the others.
    pub z: usize,
    /// Where its `Items.AddRange(...)` statement is (first and last line), to rewrite the list.
    pub items_line: Option<(usize, usize)>,
}

#[derive(Serialize, Debug, PartialEq, Default)]
pub struct Form {
    /// Properties of the form itself (`ClientSize`, `Text`…).
    pub props: Vec<Prop>,
    pub controls: Vec<Control>,
    /// Old files write `this.button1`, new ones just `button1`; new lines follow the file's habit.
    pub uses_this: bool,
    /// Likewise `System.Drawing.Point` in old files and plain `Point` in new ones.
    pub qualified: bool,
    /// The line of the form's last own property (where a new one would go).
    pub last_line: usize,
    /// False when the text has no `InitializeComponent` – then it is not a designer file.
    pub found: bool,
    /// Event handlers of the form itself (`Load += Form1_Load;`).
    pub events: Vec<Prop>,
    /// The first line of the form's own block, and its first `Controls.Add`.
    pub block_line: Option<usize>,
    pub add_line: Option<usize>,
    /// A new `x = new Button();` goes after this line, a new field after `field_after`.
    pub create_after: usize,
    pub field_after: usize,
    /// The closing brace of `InitializeComponent`.
    pub end_line: usize,
    /// The opening brace of `InitializeComponent`.
    pub body_line: usize,
    /// True when the method creates `components` (timers and tool tips are created with it).
    pub has_components: bool,
}

/// `button1_Click` out of `button1_Click`, `this.button1_Click` or
/// `new System.EventHandler(this.button1_Click)`.
fn handler_name(value: &str) -> String {
    let inner = if value.starts_with("new ") { arguments(value).unwrap_or(value) } else { value };
    inner.trim().trim_start_matches("this.").to_string()
}

/// Who a method call is about: `panel1.SuspendLayout()` → `panel1`, and also
/// `((System.ComponentModel.ISupportInitialize)grid1).BeginInit()` → `grid1`.
fn call_subject(statement: &str) -> &str {
    if let Some(rest) = statement.strip_prefix("((") {
        // Skip the cast: the name sits between the first and the second `)`.
        if let Some((_, after)) = rest.split_once(')') {
            return after.split(')').next().unwrap_or("").trim().trim_start_matches('(').trim_start_matches("this.");
        }
    }
    statement.split('.').next().unwrap_or("")
}

/// True for names like `button1` or `_grid` (letters, digits, underscores; not starting with a digit).
fn is_identifier(text: &str) -> bool {
    let mut chars = text.chars();
    // `matches!` checks a value against a pattern; here: the first character, if there is one.
    matches!(chars.next(), Some(c) if c.is_alphabetic() || c == '_') && chars.all(|c| c.is_alphanumeric() || c == '_')
}

/// Splits `a = b` at the first `=` that is an assignment (not `==`, `+=`, `=>`…).
fn split_assignment(statement: &str) -> Option<(&str, &str)> {
    let bytes = statement.as_bytes();
    let mut in_string = false;
    for (i, &byte) in bytes.iter().enumerate() {
        match byte {
            b'"' if i == 0 || bytes[i - 1] != b'\\' => in_string = !in_string,
            b'=' if !in_string => {
                let before = if i > 0 { bytes[i - 1] } else { b' ' };
                let after = bytes.get(i + 1).copied().unwrap_or(b' ');
                if matches!(before, b'=' | b'+' | b'-' | b'!' | b'<' | b'>') || matches!(after, b'=' | b'>') {
                    return None; // an event (`+=`) or a comparison, not a property
                }
                return Some((statement[..i].trim(), statement[i + 1..].trim()));
            }
            _ => {}
        }
    }
    None
}

/// The text between the first `(` and the last `)`.
fn arguments(text: &str) -> Option<&str> {
    let open = text.find('(')?;
    let close = text.rfind(')')?;
    (close > open).then(|| text[open + 1..close].trim())
}

/// `new System.Windows.Forms.Button()` → `Button`. Only constructors without arguments count
/// (that is how the designer creates controls; `new Point(1, 2)` is a value, not a control),
/// plus `new Timer(components)` – the way components such as timers are created.
fn created_kind(value: &str) -> Option<(String, String)> {
    let rest = value.strip_prefix("new ")?.trim();
    let class = rest
        .strip_suffix("()")
        .or_else(|| rest.strip_suffix("(components)"))
        .or_else(|| rest.strip_suffix("(this.components)"))?
        .trim();
    let kind = class.rsplit('.').next()?;
    // A tuple: two values returned together – the short kind and the class as written.
    is_identifier(kind).then(|| (kind.to_string(), class.to_string()))
}

pub fn parse(text: &str) -> Form {
    let lines: Vec<&str> = text.lines().collect();
    let mut form = Form::default();
    // `position` finds the index of the first line that matches.
    let Some(start) = lines.iter().position(|line| line.contains("void InitializeComponent")) else {
        return form;
    };
    form.found = true;
    form.create_after = start + 1;
    form.end_line = lines.len().saturating_sub(1);

    // Collect whole statements: most are one line, a few (long lists) run over several.
    let mut statements: Vec<(String, usize, usize)> = Vec::new();
    let mut depth = 0i32;
    let mut pending = String::new();
    let mut pending_start = 0;
    for (index, raw) in lines.iter().enumerate().skip(start + 1) {
        let line = raw.trim();
        if pending.is_empty() {
            if line.is_empty() || line.starts_with("//") || line.starts_with('#') {
                continue;
            }
            if line == "{" {
                if depth == 0 {
                    form.create_after = index;
                    form.body_line = index;
                }
                depth += 1;
                continue;
            }
            if line == "}" {
                depth -= 1;
                if depth <= 0 {
                    form.end_line = index;
                    break; // the end of InitializeComponent
                }
                continue;
            }
            pending_start = index;
        }
        if !pending.is_empty() {
            pending.push(' ');
        }
        pending.push_str(line);
        if line.ends_with(';') {
            // `std::mem::take` hands over the collected text and leaves an empty one behind.
            let statement = std::mem::take(&mut pending);
            statements.push((statement.trim_end_matches(';').trim().to_string(), pending_start, index));
        }
    }

    for (full, line, end) in statements {
        if full.starts_with("this.") {
            form.uses_this = true;
        }
        if full.contains("System.Drawing.") {
            form.qualified = true;
        }
        let statement = full.strip_prefix("this.").unwrap_or(&full);

        if let Some((left, value)) = split_assignment(statement) {
            // A new control: `button1 = new Button()`.
            if is_identifier(left) {
                if let Some((kind, class)) = created_kind(value) {
                    if left == "components" {
                        // `components = new Container();` – the holder of timers and such, not a control.
                        form.has_components = true;
                        form.create_after = end;
                        continue;
                    }
                    form.controls.push(Control {
                        name: left.to_string(),
                        kind,
                        class,
                        parent: None,
                        props: Vec::new(),
                        items: Vec::new(),
                        last_line: end,
                        events: Vec::new(),
                        lines: vec![(line, end)],
                        block_line: None,
                        add_line: None,
                        field_line: None,
                        z: 0,
                        items_line: None,
                    });
                    form.create_after = end;
                    continue;
                }
            }
            let prop = |name: &str| Prop { name: name.to_string(), value: value.to_string(), line, end };
            // `rsplit_once` cuts at the last dot: "button1.Location" → ("button1", "Location").
            match left.rsplit_once('.') {
                Some((owner, name)) => {
                    if let Some(control) = form.controls.iter_mut().find(|c| c.name == owner) {
                        control.props.push(prop(name));
                        control.last_line = end;
                        control.lines.push((line, end));
                        control.block_line.get_or_insert(line);
                    }
                }
                // The form's own properties start with a capital letter (`ClientSize`); a lowercase
                // name here is a component made with arguments (a timer), which is not drawn.
                None if is_identifier(left) && left.starts_with(char::is_uppercase) => {
                    form.props.push(prop(left));
                    form.last_line = end;
                    form.block_line.get_or_insert(line);
                }
                None => {}
            }
            continue;
        }

        // An event: `button1.Click += button1_Click;` (or just `Load += …` for the form).
        if let Some((left, right)) = statement.split_once("+=") {
            let left = left.trim();
            let event = |name: &str| Prop { name: name.to_string(), value: handler_name(right.trim()), line, end };
            match left.rsplit_once('.') {
                Some((owner, name)) => {
                    if let Some(control) = form.controls.iter_mut().find(|c| c.name == owner) {
                        control.events.push(event(name));
                        control.lines.push((line, end));
                        control.block_line.get_or_insert(line);
                    }
                }
                None if is_identifier(left) => {
                    form.events.push(event(left));
                    form.block_line.get_or_insert(line);
                }
                None => {}
            }
            continue;
        }

        // Method calls: who is inside whom, and the entries of menus.
        let Some(args) = arguments(statement) else { continue };
        let call = &statement[..statement.find('(').unwrap_or(0)];
        if let Some(owner) = call.strip_suffix("Controls.Add") {
            // `panel1.Controls.Add(x)` → owner "panel1."; `Controls.Add(x)` → the form itself.
            let owner = owner.trim_end_matches('.');
            let child = args.split(',').next().unwrap_or("").trim().trim_start_matches("this.");
            if let Some(control) = form.controls.iter_mut().find(|c| c.name == child) {
                control.parent = Some(owner.to_string());
                control.lines.push((line, end)); // deleting the child takes this line with it
                control.z = line;
            }
            if owner.is_empty() {
                form.add_line.get_or_insert(line);
                form.block_line.get_or_insert(line);
            } else if let Some(control) = form.controls.iter_mut().find(|c| c.name == owner) {
                control.add_line.get_or_insert(line);
                control.block_line.get_or_insert(line);
            }
        } else if let Some(owner) = call.strip_suffix(".Items.AddRange").or_else(|| call.strip_suffix(".DropDownItems.AddRange")) {
            // `menuStrip1.Items.AddRange(new ToolStripItem[] { fileMenu, editMenu })`
            let names: Vec<String> = match (args.find('{'), args.rfind('}')) {
                (Some(open), Some(close)) if close > open => args[open + 1..close]
                    .split(',')
                    .map(|name| name.trim().trim_start_matches("this.").to_string())
                    .filter(|name| is_identifier(name))
                    .collect(),
                _ => Vec::new(),
            };
            if let Some(control) = form.controls.iter_mut().find(|c| c.name == owner) {
                control.items = names;
                control.items_line = Some((line, end));
                control.block_line.get_or_insert(line);
            }
        } else if let Some(owner) = call.strip_suffix(".Items.Add").or_else(|| call.strip_suffix(".DropDownItems.Add")) {
            // One entry added on its own line: `menuStrip1.Items.Add(fileMenu);`
            let child = args.trim().trim_start_matches("this.").to_string();
            if let Some(control) = form.controls.iter_mut().find(|c| c.name == child) {
                control.lines.push((line, end));
            } else {
                continue; // `comboBox1.Items.Add("text")` – a value, not an entry we know
            }
            if let Some(control) = form.controls.iter_mut().find(|c| c.name == owner) {
                control.items.push(child);
                control.block_line.get_or_insert(line);
            }
        } else {
            // `panel1.SuspendLayout()`, `((ISupportInitialize)grid1).EndInit()` and the like.
            let subject = call_subject(statement);
            if let Some(control) = form.controls.iter_mut().find(|c| c.name == subject) {
                control.lines.push((line, end));
            }
        }
    }

    // The fields below the method: `private Button button1;`.
    form.field_after = form.end_line;
    let mut seen_field = false;
    for (index, raw) in lines.iter().enumerate().skip(form.end_line + 1) {
        let line = raw.trim();
        if line == "#endregion" && !seen_field {
            form.field_after = index;
            continue;
        }
        let Some(declaration) = line.strip_prefix("private ").and_then(|rest| rest.strip_suffix(';')) else { continue };
        // `rsplit_once` at the last space: ("System.Windows.Forms.Button", "button1").
        let Some((_, name)) = declaration.trim().rsplit_once(' ') else { continue };
        if !is_identifier(name) {
            continue;
        }
        seen_field = true;
        form.field_after = index;
        if let Some(control) = form.controls.iter_mut().find(|c| c.name == name) {
            control.field_line = Some(index);
        }
    }
    form
}

/// Reads the form out of the text of a `*.Designer.cs` file (the editor passes what it shows,
/// including edits that are not saved yet).
#[tauri::command]
pub fn parse_designer(text: String) -> Form {
    parse(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODERN: &str = r#"namespace Demo
{
    partial class Form1
    {
        private void InitializeComponent()
        {
            button1 = new Button();
            panel1 = new Panel();
            menuStrip1 = new MenuStrip();
            fileMenu = new ToolStripMenuItem();
            timer1 = new System.Windows.Forms.Timer(components);
            panel1.SuspendLayout();
            SuspendLayout();
            //
            // button1
            //
            button1.Location = new Point(12, 34);
            button1.Name = "button1";
            button1.Size = new Size(94, 29);
            button1.Text = "OK = go";
            button1.Click += button1_Click;
            //
            // panel1
            //
            panel1.Controls.Add(button1);
            panel1.Dock = DockStyle.Fill;
            //
            // menuStrip1
            //
            menuStrip1.Items.AddRange(new ToolStripItem[] {
                fileMenu });
            //
            // Form1
            //
            ClientSize = new Size(800, 450);
            Controls.Add(panel1);
            Controls.Add(menuStrip1);
            Text = "Demo";
            panel1.ResumeLayout(false);
            ResumeLayout(false);
        }

        private Button button1;
    }
}"#;

    fn control<'a>(form: &'a Form, name: &str) -> &'a Control {
        form.controls.iter().find(|c| c.name == name).unwrap()
    }
    fn value<'a>(props: &'a [Prop], name: &str) -> &'a str {
        &props.iter().find(|p| p.name == name).unwrap().value
    }

    #[test]
    fn reads_controls_properties_and_nesting() {
        let form = parse(MODERN);
        assert!(form.found && !form.uses_this && !form.qualified);
        // The timer is a component: known, but placed nowhere.
        let names: Vec<&str> = form.controls.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["button1", "panel1", "menuStrip1", "fileMenu", "timer1"]);
        assert_eq!(control(&form, "timer1").kind, "Timer");
        assert_eq!(control(&form, "timer1").parent, None);

        let button = control(&form, "button1");
        assert_eq!(button.kind, "Button");
        assert_eq!(button.parent.as_deref(), Some("panel1"));
        assert_eq!(value(&button.props, "Location"), "new Point(12, 34)");
        assert_eq!(value(&button.props, "Text"), "\"OK = go\""); // the `=` inside the text is left alone
        assert!(button.props.iter().all(|p| p.name != "Click")); // an event, not a property

        assert_eq!(control(&form, "panel1").parent.as_deref(), Some(""));
        assert_eq!(control(&form, "fileMenu").parent, None);
        assert_eq!(control(&form, "menuStrip1").items, ["fileMenu"]);
        assert_eq!(value(&form.props, "ClientSize"), "new Size(800, 450)");
        assert_eq!(value(&form.props, "Text"), "\"Demo\"");
    }

    #[test]
    fn remembers_lines_so_the_editor_can_rewrite_them() {
        let form = parse(MODERN);
        let lines: Vec<&str> = MODERN.lines().collect();
        let location = control(&form, "button1").props.iter().find(|p| p.name == "Location").unwrap();
        assert_eq!(lines[location.line].trim(), "button1.Location = new Point(12, 34);");
        assert_eq!(location.line, location.end);
        // The last statement of the button is its `Controls.Add`-free block's last property.
        assert_eq!(lines[control(&form, "button1").last_line].trim(), "button1.Text = \"OK = go\";");
    }

    #[test]
    fn knows_events_and_what_belongs_to_a_control() {
        let form = parse(MODERN);
        let lines: Vec<&str> = MODERN.lines().collect();
        let button = control(&form, "button1");
        assert_eq!(value(&button.events, "Click"), "button1_Click");
        assert_eq!(lines[button.field_line.unwrap()].trim(), "private Button button1;");
        // Its own statements, and the line that puts it into the panel.
        let owned: Vec<&str> = button.lines.iter().map(|(from, _)| lines[*from].trim()).collect();
        assert!(owned.contains(&"button1 = new Button();"));
        assert!(owned.contains(&"button1.Click += button1_Click;"));
        assert!(owned.contains(&"panel1.Controls.Add(button1);"));
        let panel = control(&form, "panel1");
        assert!(panel.lines.iter().any(|(from, _)| lines[*from].trim() == "panel1.SuspendLayout();"));
        assert_eq!(lines[panel.add_line.unwrap()].trim(), "panel1.Controls.Add(button1);");
        assert!(control(&form, "panel1").z < control(&form, "menuStrip1").z);

        assert_eq!(lines[form.create_after].trim(), "timer1 = new System.Windows.Forms.Timer(components);");
        assert_eq!(lines[form.body_line].trim(), "{");
        let menu = control(&form, "menuStrip1");
        assert_eq!(lines[menu.items_line.unwrap().1].trim(), "fileMenu });");
        assert_eq!(lines[form.block_line.unwrap()].trim(), "ClientSize = new Size(800, 450);");
        assert_eq!(lines[form.add_line.unwrap()].trim(), "Controls.Add(panel1);");
        assert_eq!(lines[form.end_line].trim(), "}");
        assert_eq!(form.field_after, button.field_line.unwrap());
    }

    #[test]
    fn reads_old_style_event_handlers_and_casts() {
        assert_eq!(handler_name("new System.EventHandler(this.button1_Click)"), "button1_Click");
        assert_eq!(call_subject("((System.ComponentModel.ISupportInitialize)(this.grid1)).BeginInit()"), "grid1");
        assert_eq!(call_subject("((System.ComponentModel.ISupportInitialize)grid1).BeginInit()"), "grid1");
    }

    #[test]
    fn reads_entries_added_one_by_one_and_the_components_holder() {
        let text = "void InitializeComponent()\n{\n\
            components = new System.ComponentModel.Container();\n\
            menu = new MenuStrip();\n\
            open = new ToolStripMenuItem();\n\
            list = new ListBox();\n\
            menu.Items.Add(open);\n\
            list.Items.Add(\"text\");\n}\n";
        let form = parse(text);
        assert!(form.has_components);
        assert_eq!(form.controls.len(), 3); // `components` itself is not one of them
        assert_eq!(control(&form, "menu").items, ["open"]);
        assert!(control(&form, "open").lines.contains(&(6, 6)));
        assert!(control(&form, "list").items.is_empty());
    }

    #[test]
    fn understands_the_older_style_with_this_and_namespaces() {
        let old = "private void InitializeComponent()\n{\n\
            this.label1 = new System.Windows.Forms.Label();\n\
            this.label1.Location = new System.Drawing.Point(5, 6);\n\
            this.Controls.Add(this.label1);\n\
            this.ClientSize = new System.Drawing.Size(300, 200);\n}\n";
        let form = parse(old);
        assert!(form.uses_this && form.qualified);
        assert_eq!(control(&form, "label1").kind, "Label");
        assert_eq!(control(&form, "label1").parent.as_deref(), Some(""));
        assert_eq!(value(&form.props, "ClientSize"), "new System.Drawing.Size(300, 200)");
    }

    #[test]
    fn a_file_without_initialize_component_is_not_a_form() {
        assert!(!parse("class Program { static void Main() {} }").found);
    }
}
