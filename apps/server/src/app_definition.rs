//! A closed data format for built-in views. This module neither executes actions
//! nor grants access. Callers must authorize records and resolve asset IDs.
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;

#[cfg(test)]
mod tests;

pub(crate) const MAX_BYTES: usize = 256 * 1024;
const MAX_RECORD_BYTES: usize = 16 * 1024;
const MAX_FIELDS: usize = 64;
const MAX_GROUPS: usize = 16;

/// Construct only by parsing and validating the entire document.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Definition(Document);

pub(crate) use tuki_protocol::{AppAction as Action, AppFieldKind as Kind, AppViewSpec as View};
use tuki_protocol::{
    AppCollection as Collection, AppDesign as Document, AppField as Field, AppLayout as Layout,
    AppScreen, AppView,
};

/// Locations use indices so that errors never repeat submitted values.
#[derive(Debug, PartialEq)]
pub struct Invalid {
    pub location: String,
    pub reason: &'static str,
}

impl std::fmt::Display for Invalid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.location, self.reason)
    }
}

impl std::error::Error for Invalid {}

fn invalid(location: impl Into<String>, reason: &'static str) -> Invalid {
    Invalid {
        location: location.into(),
        reason,
    }
}

fn identifier(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

pub(crate) fn label(name: &str) -> bool {
    !name.trim().is_empty() && name.chars().count() <= 80 && !name.contains(char::is_control)
}

impl Definition {
    pub(crate) fn into_design(self) -> Document {
        self.0
    }

    pub fn name(&self) -> &str {
        &self.0.name
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, Invalid> {
        if bytes.len() > MAX_BYTES {
            return Err(invalid("definition", "too large"));
        }
        let doc: Document = serde_json::from_slice(bytes).map_err(|e| {
            invalid(
                format!("line {}, column {}", e.line(), e.column()),
                "invalid definition syntax or property",
            )
        })?;
        let candidate = Self(doc);
        candidate.validate()?;
        // Serde also reads structs from positional arrays and unit variants
        // from objects. Require the named JSON shape at every level. Decode
        // the typed document first so duplicate keys cannot be collapsed.
        let shape = serde_json::to_value(&candidate).expect("serializable definition");
        if !serde_json::from_slice::<Value>(bytes).is_ok_and(|input| input == shape) {
            return Err(invalid("definition", "unexpected JSON shape"));
        }
        Ok(candidate)
    }

    fn collection(&self, id: &str) -> Option<&Collection> {
        self.0.collections.iter().find(|c| c.id == id)
    }

    fn validate(&self) -> Result<(), Invalid> {
        let doc = &self.0;
        if doc.format != 1 {
            return Err(invalid("format", "unsupported version"));
        }
        if !label(&doc.name) {
            return Err(invalid("name", "invalid label"));
        }
        if !(1..=MAX_GROUPS).contains(&doc.collections.len()) {
            return Err(invalid("collections", "expected 1 to 16 collections"));
        }
        if !(1..=MAX_GROUPS).contains(&doc.views.len()) {
            return Err(invalid("views", "expected 1 to 16 views"));
        }
        let mut ids = HashSet::new();
        for (i, c) in doc.collections.iter().enumerate() {
            let path = format!("collections[{i}]");
            if !identifier(&c.id) || !ids.insert(&c.id) {
                return Err(invalid(format!("{path}.id"), "invalid or duplicate ID"));
            }
            if !(1..=MAX_FIELDS).contains(&c.fields.len()) {
                return Err(invalid(format!("{path}.fields"), "expected 1 to 64 fields"));
            }
            let mut fields = HashSet::new();
            for (j, f) in c.fields.iter().enumerate() {
                let path = format!("{path}.fields[{j}]");
                if !identifier(&f.id) || !fields.insert(&f.id) {
                    return Err(invalid(format!("{path}.id"), "invalid or duplicate ID"));
                }
                if !label(&f.label) {
                    return Err(invalid(format!("{path}.label"), "invalid label"));
                }
                match &f.kind {
                    Kind::References { collection } if self.collection(collection).is_none() => {
                        return Err(invalid(
                            format!("{path}.kind.collection"),
                            "unknown collection",
                        ));
                    }
                    Kind::Money { currency }
                        if currency.len() != 3
                            || !currency.bytes().all(|c| c.is_ascii_uppercase()) =>
                    {
                        return Err(invalid(
                            format!("{path}.kind.currency"),
                            "expected three uppercase letters",
                        ));
                    }
                    _ => {}
                }
            }
        }
        let mut views = HashSet::new();
        for (i, v) in doc.views.iter().enumerate() {
            let path = format!("views[{i}]");
            if !identifier(&v.id) || !views.insert(&v.id) {
                return Err(invalid(format!("{path}.id"), "invalid or duplicate ID"));
            }
            let c = self
                .collection(&v.collection)
                .ok_or_else(|| invalid(format!("{path}.collection"), "unknown collection"))?;
            v.validate(c, &path)?;
        }
        Ok(())
    }

    /// A failed candidate cannot replace the caller's last valid draft.
    pub fn revise(&self, bytes: &[u8]) -> Result<Self, Invalid> {
        let next = Self::parse(bytes)?;
        self.check_successor(&next)?;
        Ok(next)
    }

    pub(crate) fn check_successor(&self, next: &Self) -> Result<(), Invalid> {
        if self.0.collections.len() != next.0.collections.len() {
            return Err(invalid("collections", "collection membership changed"));
        }
        for (i, c) in self.0.collections.iter().enumerate() {
            let path = format!("collections[{i}]");
            let new = next
                .collection(&c.id)
                .ok_or_else(|| invalid(&path, "missing collection"))?;
            for (j, f) in c.fields.iter().enumerate() {
                if new
                    .field(&f.id)
                    .is_none_or(|n| n.kind != f.kind || n.required != f.required)
                {
                    return Err(invalid(
                        format!("{path}.fields[{j}]"),
                        "stored field removed or changed",
                    ));
                }
            }
            if new
                .fields
                .iter()
                .any(|f| f.required && c.field(&f.id).is_none())
            {
                return Err(invalid(path, "new fields must be optional"));
            }
        }
        // Views may be added, but an existing ID must keep its target forever.
        for (i, v) in self.0.views.iter().enumerate() {
            if !next
                .0
                .views
                .iter()
                .any(|n| n.id == v.id && n.collection == v.collection)
            {
                return Err(invalid(
                    format!("views[{i}]"),
                    "view removed or target changed",
                ));
            }
        }
        Ok(())
    }

    /// Restore presentation, retaining the schema needed to read newer records.
    /// The caller supplies a historical revision of the same app.
    pub fn restore(&self, earlier: &Self) -> Result<Self, Invalid> {
        earlier.check_successor(self)?;
        let mut restored = earlier.clone();
        for group in &mut restored.0.collections {
            let current = self.collection(&group.id).expect("compatible collection");
            for field in &current.fields {
                if group.field(&field.id).is_none() {
                    group.fields.push(field.clone());
                }
            }
        }
        for view in &self.0.views {
            if restored.view(&view.id).is_err() {
                restored.0.views.push(view.clone());
            }
        }
        // Combining old labels with newer fields can exceed the byte limit
        // even though both inputs fit independently.
        if serde_json::to_vec(&restored)
            .expect("serializable definition")
            .len()
            > MAX_BYTES
        {
            return Err(invalid("definition", "too large"));
        }
        Ok(restored)
    }

    /// Only presentation changes and additive, optional data are routine.
    /// Compare with the working draft, independently of published compatibility.
    pub(crate) fn needs_review(&self, next: &Self) -> bool {
        if self.check_successor(next).is_err() {
            return true;
        }
        next.0.views.iter().any(|view| {
            let old = self.view(&view.id).ok();
            let actions = old.map_or(&[][..], |v| v.actions.as_slice());
            if actions.len() != view.actions.len()
                || actions.iter().any(|a| !view.actions.contains(a))
                || old.is_some_and(|v| v.fields.iter().any(|id| !view.visible(id)))
            {
                return true;
            }
            // Existing data needs review when first exposed or added to a writable view.
            let writable = view
                .actions
                .iter()
                .any(|a| matches!(a, Action::Create {} | Action::Edit {}));
            view.fields.iter().any(|id| {
                if old.is_some_and(|v| v.visible(id))
                    || self
                        .collection(&view.collection)
                        .and_then(|c| c.field(id))
                        .is_none()
                {
                    return false;
                }
                writable
                    || !self
                        .0
                        .views
                        .iter()
                        .any(|v| v.collection == view.collection && v.visible(id))
            })
        })
    }

    /// Synthetic cells only. Image names are placeholders, never asset lookups.
    pub(crate) fn sample(&self) -> Value {
        let views: Vec<_> = self
            .0
            .views
            .iter()
            .map(|view| {
                let collection = self.collection(&view.collection).expect("validated view");
                let cells: Vec<_> = view
                    .fields
                    .iter()
                    .map(|id| {
                        let field = collection.field(id).expect("validated field");
                        let value = match field.kind {
                            Kind::Text {} => serde_json::json!("Sample text"),
                            Kind::Integer {} => serde_json::json!(3),
                            Kind::Money { .. } => serde_json::json!(1299),
                            Kind::Boolean {} => serde_json::json!(true),
                            Kind::Image {} => serde_json::json!("sample_image"),
                            Kind::References { .. } => serde_json::json!([]),
                        };
                        serde_json::json!({"field":id, "value":value})
                    })
                    .collect();
                serde_json::json!({"view":view.id,"layout":view.layout,"cells":cells})
            })
            .collect();
        serde_json::json!({"simulated":true,"views":views})
    }

    pub(crate) fn view(&self, id: &str) -> Result<&View, Invalid> {
        self.0
            .views
            .iter()
            .find(|v| v.id == id)
            .ok_or_else(|| invalid("view", "unknown view"))
    }

    /// A scoped suggestion may replace or reset exactly one override.
    pub(crate) fn matches_screen_edit(
        mut self,
        proposed: &Document,
        id: &str,
        screen: AppScreen,
    ) -> bool {
        let Some((index, view)) = self
            .0
            .views
            .iter_mut()
            .enumerate()
            .find(|(_, v)| v.id == id)
        else {
            return false;
        };
        let Some(next) = proposed.views.get(index) else {
            return false;
        };
        match screen {
            AppScreen::Desktop => view.desktop = next.desktop.clone(),
            AppScreen::Tablet => view.tablet = next.tablet.clone(),
            AppScreen::Phone => view.phone = next.phone.clone(),
        }
        &self.0 == proposed
    }

    /// Include field metadata only for fields shown in each published view.
    pub(crate) fn visible_views(&self) -> Vec<AppView> {
        self.0
            .views
            .iter()
            .map(|view| {
                let collection = self.collection(&view.collection).expect("validated view");
                AppView {
                    id: view.id.clone(),
                    collection: view.collection.clone(),
                    layout: view.layout,
                    appearance: view.appearance.clone(),
                    desktop: view.desktop.clone(),
                    tablet: view.tablet.clone(),
                    phone: view.phone.clone(),
                    fields: view
                        .fields
                        .iter()
                        .map(|id| collection.field(id).expect("validated field").clone())
                        .collect(),
                    actions: view
                        .actions
                        .iter()
                        .filter(|a| !matches!(a, Action::Purge {}))
                        .cloned()
                        .collect(),
                }
            })
            .collect()
    }

    /// One collection, with the chosen view first. Every layout shares stable field IDs.
    pub(crate) fn starter(
        name: String,
        fields: Vec<Field>,
        layout: Layout,
    ) -> Result<Self, Invalid> {
        let mut actions = vec![Action::Create {}, Action::Edit {}, Action::Delete {}];
        for field in &fields {
            if matches!(field.kind, Kind::References { .. }) {
                return Err(invalid(
                    "fields",
                    "a starter has one independent collection",
                ));
            }
            if matches!(field.kind, Kind::Boolean {}) {
                actions.push(Action::Toggle {
                    field: field.id.clone(),
                });
            }
        }
        let image = fields.iter().any(|f| matches!(f.kind, Kind::Image {}));
        let mut layouts = vec![Layout::List, Layout::Table];
        if image {
            layouts.push(Layout::Gallery);
        }
        if !layouts.contains(&layout) {
            return Err(invalid("layout", "gallery requires an image"));
        }
        layouts.sort_by_key(|l| *l != layout);
        let views = layouts
            .into_iter()
            .map(|layout| View {
                id: match layout {
                    Layout::List => "List",
                    Layout::Table => "Table",
                    Layout::Gallery => "Gallery",
                }
                .into(),
                collection: "items".into(),
                layout,
                appearance: None,
                desktop: None,
                tablet: None,
                phone: None,
                fields: fields.iter().map(|f| f.id.clone()).collect(),
                actions: actions.clone(),
            })
            .collect();
        let definition = Self(Document {
            format: 1,
            name,
            collections: vec![Collection {
                id: "items".into(),
                fields,
            }],
            views,
        });
        definition.validate()?;
        Ok(definition)
    }

    // A second editable view of the same collection must not bypass the
    // policy for a toggle exposed in the first view.
    pub(crate) fn is_toggle(&self, collection: &str, field: &str) -> bool {
        self.0.views.iter().any(|v| {
            v.collection == collection
                && v.actions
                    .iter()
                    .any(|action| matches!(action, Action::Toggle{field:id} if id==field))
        })
    }

    pub(crate) fn visible_scalar(
        &self,
        view: &View,
        id: &str,
        value: Option<&Value>,
    ) -> Result<&Kind, Invalid> {
        let field = self
            .collection(&view.collection)
            .and_then(|c| c.field(id))
            .filter(|f| view.visible(id) && !matches!(f.kind, Kind::References { .. }))
            .ok_or_else(|| invalid("query", "expected visible scalar field"))?;
        if value.is_some_and(|v| !accepts(&field.kind, v)) {
            return Err(invalid("query", "invalid filter value"));
        }
        Ok(&field.kind)
    }

    /// Call after validating the full record, including fields hidden in this view.
    pub(crate) fn references<'a>(
        &'a self,
        collection: &str,
        record: &'a Value,
    ) -> impl Iterator<Item = (&'a str, &'a str)> {
        self.collection(collection)
            .expect("validated collection")
            .fields
            .iter()
            .filter_map(move |f| {
                let Kind::References { collection } = &f.kind else {
                    return None;
                };
                Some((collection.as_str(), record.get(&f.id)?.as_array()?))
            })
            .flat_map(|(collection, ids)| {
                ids.iter()
                    .filter_map(move |id| Some((collection, id.as_str()?)))
            })
    }

    /// Return cells in display order. An absent optional value remains unknown.
    pub fn project<'a>(
        &'a self,
        view_id: &str,
        record: &'a Value,
    ) -> Result<Vec<Cell<'a>>, Invalid> {
        let v = self.view(view_id)?;
        self.validate_record(&v.collection, record)?;
        Ok(v.fields
            .iter()
            .map(|id| Cell {
                id,
                value: record.get(id),
            })
            .collect())
    }

    pub(crate) fn validate_record(&self, collection: &str, record: &Value) -> Result<(), Invalid> {
        let c = self
            .collection(collection)
            .ok_or_else(|| invalid("record", "unknown collection"))?;
        let object = record
            .as_object()
            .ok_or_else(|| invalid("record", "expected object"))?;
        if object.keys().any(|key| c.field(key).is_none()) {
            return Err(invalid("record", "unknown field"));
        }
        for (i, f) in c.fields.iter().enumerate() {
            if !object
                .get(&f.id)
                .map_or(!f.required, |value| accepts(&f.kind, value))
            {
                return Err(invalid(format!("fields[{i}]"), "missing or invalid value"));
            }
        }
        // Stop writing at the limit even if many fields contain long ID lists.
        if serde_json::to_writer(&mut [0; MAX_RECORD_BYTES][..], record).is_err() {
            return Err(invalid("record", "too large"));
        }
        Ok(())
    }
}

#[derive(Debug, PartialEq)]
pub struct Cell<'a> {
    pub id: &'a str,
    pub value: Option<&'a Value>,
}

fn accepts(kind: &Kind, value: &Value) -> bool {
    match kind {
        Kind::Text {} => value.as_str().is_some_and(|s| s.len() <= MAX_RECORD_BYTES),
        Kind::Integer {} | Kind::Money { .. } => value.is_i64(),
        Kind::Boolean {} => value.is_boolean(),
        Kind::Image {} => value.as_str().is_some_and(identifier),
        Kind::References { .. } => {
            let mut seen = HashSet::new();
            value.as_array().is_some_and(|ids| {
                ids.len() <= MAX_RECORD_BYTES / 4
                    && ids
                        .iter()
                        .all(|v| v.as_str().is_some_and(|s| identifier(s) && seen.insert(s)))
            })
        }
    }
}
pub(crate) trait ViewRules {
    fn require(&self, action: Action) -> Result<(), Invalid>;
    fn validate(&self, c: &Collection, path: &str) -> Result<(), Invalid>;
}

impl ViewRules for View {
    fn require(&self, action: Action) -> Result<(), Invalid> {
        if !self.actions.contains(&action) {
            return Err(invalid("view", "action unavailable"));
        }
        Ok(())
    }

    fn validate(&self, c: &Collection, path: &str) -> Result<(), Invalid> {
        if self.fields.is_empty() {
            return Err(invalid(format!("{path}.fields"), "empty view"));
        }
        let mut visible = HashSet::new();
        let mut image = false;
        for (i, id) in self.fields.iter().enumerate() {
            let Some(field) = c.field(id).filter(|_| visible.insert(id)) else {
                return Err(invalid(
                    format!("{path}.fields[{i}]"),
                    "unknown or duplicate field",
                ));
            };
            image |= matches!(field.kind, Kind::Image {});
        }
        if self.layout == Layout::Gallery && !image {
            return Err(invalid(
                format!("{path}.layout"),
                "gallery requires a visible image",
            ));
        }
        for (size, layout) in [
            ("desktop", &self.desktop),
            ("tablet", &self.tablet),
            ("phone", &self.phone),
        ] {
            let Some(layout) = layout else { continue };
            let location = format!("{path}.{size}");
            if layout == &Default::default() {
                return Err(invalid(location, "empty layout override"));
            }
            for ids in [&layout.order, &layout.hidden].into_iter().flatten() {
                let mut seen = HashSet::new();
                if ids.is_empty()
                    || ids
                        .iter()
                        .any(|id| !visible.contains(id) || !seen.insert(id))
                {
                    return Err(invalid(location, "expected distinct view fields"));
                }
            }
            let hidden = layout.hidden.as_deref().unwrap_or_default();
            if hidden.len() == self.fields.len()
                || self
                    .actions
                    .iter()
                    .any(|a| matches!(a, Action::Toggle {field} if hidden.contains(field)))
            {
                return Err(invalid(
                    location,
                    "keep at least one field and all quick toggles",
                ));
            }
            if layout.layout.unwrap_or(self.layout) == Layout::Gallery
                && !self.fields.iter().any(|id| {
                    !hidden.contains(id)
                        && matches!(c.field(id).map(|f| &f.kind), Some(Kind::Image {}))
                })
            {
                return Err(invalid(location, "gallery requires a visible image"));
            }
        }
        if let Some(style) = &self.appearance {
            if let Some(field) = &style.corner
                && (self.layout != Layout::Gallery
                    || !self.actions.contains(&Action::Toggle {
                        field: field.clone(),
                    }))
            {
                return Err(invalid(
                    format!("{path}.appearance.corner"),
                    "expected a gallery toggle",
                ));
            }
            let mut previous = None;
            for (i, section) in style.sections.iter().enumerate() {
                if !label(&section.title)
                    || usize::from(section.start) >= self.fields.len()
                    || previous.is_some_and(|start| start >= section.start)
                {
                    return Err(invalid(
                        format!("{path}.appearance.sections[{i}]"),
                        "invalid section",
                    ));
                }
                previous = Some(section.start);
            }
        }
        let mut actions = HashSet::new();
        for (i, action) in self.actions.iter().enumerate() {
            let valid = match action {
                Action::Toggle { field } => {
                    visible.contains(field)
                        && matches!(c.field(field).map(|f| &f.kind), Some(Kind::Boolean {}))
                }
                Action::Create {} => c
                    .fields
                    .iter()
                    .all(|f| !f.required || visible.contains(&f.id)),
                Action::Edit {} | Action::Delete {} => true,
                Action::Purge {} => self.actions.contains(&Action::Delete {}),
            };
            if !valid || !actions.insert(action) {
                return Err(invalid(
                    format!("{path}.actions[{i}]"),
                    "invalid or duplicate action",
                ));
            }
        }
        Ok(())
    }
}
