use super::*;
use serde_json::json;

fn priced() -> Value {
    json!({
        "format":1,"name":"Equipment bids",
        "collections":[{"id":"bids","fields":[
            {"id":"item","label":"Item","kind":{"type":"text"},"required":true},
            {"id":"cost","label":"Cost","kind":{"type":"money","currency":"USD"},"required":true},
            {"id":"delivery","label":"Delivery","kind":{"type":"money","currency":"USD"},"required":false},
            {"id":"star","label":"Favorite","kind":{"type":"boolean"},"required":true}
        ]}],
        "views":[{"id":"main","collection":"bids","layout":"table",
            "fields":["item","cost","delivery","star"],
            "actions":[{"type":"create"},{"type":"edit"},{"type":"toggle","field":"star"}]}]
    })
}

fn images() -> Value {
    json!({
        "format":1,"name":"Print studies",
        "collections":[{"id":"prints","fields":[
            {"id":"art","label":"Image","kind":{"type":"image"},"required":true},
            {"id":"pass","label":"Pass","kind":{"type":"integer"},"required":true},
            {"id":"sources","label":"Sources","kind":{"type":"references","collection":"prints"},"required":false}
        ]}],
        "views":[{"id":"main","collection":"prints","layout":"gallery",
            "fields":["art","pass","sources"],"actions":[{"type":"create"}]}]
    })
}

fn parse(doc: &Value) -> Result<Definition, Invalid> {
    Definition::parse(doc.to_string().as_bytes())
}

fn extended() -> Value {
    let mut next = priced();
    next["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(json!(
            {"id":"service","label":"Service interval","kind":{"type":"integer"},"required":false}
        ));
    next["collections"][0]["fields"][0]["label"] = json!("Equipment");
    next["views"][0]["fields"] = json!(["star", "item", "service", "cost"]);
    next["views"][0]["layout"] = json!("list");
    next
}

#[test]
fn a_scoped_edit_cannot_also_change_a_sibling_layout() {
    let mut doc = priced();
    let original = parse(&doc).unwrap();
    doc["views"][0]["phone"] = json!({"order":["cost"]});
    let phone = parse(&doc).unwrap();
    doc["views"][0]["tablet"] = json!({"spacing":"compact"});
    let mixed = parse(&doc).unwrap();
    assert_eq!(
        [
            original
                .clone()
                .matches_screen_edit(&phone.0, "main", AppScreen::Phone),
            phone.matches_screen_edit(&original.0, "main", AppScreen::Phone),
            original.matches_screen_edit(&mixed.0, "main", AppScreen::Phone),
        ],
        [true, true, false],
        "phone edit leaked into tablet"
    );
}

#[test]
fn screen_layouts_restore_without_changing_fields_or_actions() {
    let mut doc = priced();
    let original = parse(&doc).unwrap();
    doc["views"][0]["phone"] = json!({"layout":"list","order":["cost"],"hidden":["delivery"]});
    doc["views"][0]["tablet"] = json!({"spacing":"compact"});
    doc["views"][0]["desktop"] = json!({"alignment":"end"});
    let custom = parse(&doc).unwrap();
    assert!(!original.needs_review(&custom));
    let view = &serde_json::to_value(custom.visible_views()).unwrap()[0];
    assert_eq!(view["fields"].as_array().unwrap().len(), 4);
    for key in ["desktop", "tablet", "phone", "actions"] {
        assert_eq!(view[key], doc["views"][0][key]);
    }
    assert_eq!(original.restore(&custom).unwrap(), custom);
    assert_eq!(custom.restore(&original).unwrap(), original);
    for bad in [
        json!({}),
        json!({"layout":"gallery"}),
        json!({"hidden":["star"]}),
        json!({"hidden":["missing"]}),
        json!({"order":["cost","cost"]}),
        json!({"order":[]}),
        json!({"actions":[]}),
        json!({"script":"invalid"}),
    ] {
        doc["views"][0]["phone"] = bad;
        assert!(parse(&doc).is_err());
    }
    let mut gallery = images();
    gallery["views"][0]["tablet"] = json!({"hidden":["art"]});
    assert!(parse(&gallery).is_err());
    gallery["views"][0]["tablet"]["layout"] = json!("list");
    assert!(parse(&gallery).is_ok());
    gallery["views"][0]["tablet"]["hidden"] = json!(["art", "pass", "sources"]);
    assert!(parse(&gallery).is_err());
}

#[test]
fn gallery_appearance_round_trips_and_restores_without_changing_actions() {
    let mut doc = priced();
    doc["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"art","label":"Photo","kind":{"type":"image"},"required":false}));
    doc["views"][0]["fields"] = json!(["art", "item", "cost", "star"]);
    doc["views"][0]["layout"] = json!("gallery");
    let original = parse(&doc).unwrap();
    let style = json!({
        "spacing":"compact","imageSize":"large","alignment":"center",
        "corner":"star","sections":[{"start":1,"title":"Details"}]
    });
    doc["views"][0]["appearance"] = style.clone();
    let custom = parse(&doc).unwrap();
    assert!(!original.needs_review(&custom));
    let visible = serde_json::to_value(custom.visible_views()).unwrap();
    assert_eq!(visible[0]["appearance"], style);
    let restored = custom.restore(&original).unwrap();
    assert_eq!(restored, original);
    assert_eq!(restored.restore(&custom).unwrap(), custom);
    for invalid in [json!("item"), json!("unknown")] {
        doc["views"][0]["appearance"]["corner"] = invalid;
        assert!(parse(&doc).is_err());
    }
    doc["views"][0]["appearance"] = style;
    doc["views"][0]["actions"] = json!([{"type":"edit"}]);
    assert!(parse(&doc).is_err());
}

#[test]
fn restoring_a_view_preserves_newer_fields_and_values() {
    let first = parse(&priced()).unwrap();
    let current = first.revise(extended().to_string().as_bytes()).unwrap();
    let mut row = json!({"item":"Stand","cost":1599,"star":false});
    assert_eq!(current.project("main", &row).unwrap()[2].value, None);
    row["service"] = json!(12);
    row["star"] = json!(true);
    let restored = current.restore(&first).unwrap();
    let cells = restored
        .project("main", &row)
        .expect("the restored schema must accept existing records");
    assert_eq!(
        cells.iter().map(|c| c.id).collect::<Vec<_>>(),
        ["item", "cost", "delivery", "star"]
    );
    assert_eq!(cells[2].value, None);
    assert_eq!(cells[3].value, Some(&json!(true)));
    let doc = serde_json::to_value(&restored).unwrap();
    assert_eq!(doc["views"], priced()["views"]);
    assert_eq!(doc["collections"][0]["fields"][0]["label"], "Item");
    let reopened = parse(&doc).unwrap();
    let visible = reopened.revise(extended().to_string().as_bytes()).unwrap();
    assert_eq!(
        visible.project("main", &row).unwrap()[2].value,
        Some(&json!(12))
    );
    row["service"] = json!("invalid");
    assert!(reopened.project("main", &row).is_err());
}

#[test]
fn behavior_follows_bindings_even_when_names_and_storage_order_change() {
    let mut doc = images();
    doc["name"] = priced()["name"].clone();
    doc["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .reverse();
    let design = parse(&doc).unwrap();
    let row = json!({"art":"img-42","pass":3,"sources":["print-b","print-a"]});
    let cells = design.project("main", &row).unwrap();
    assert_eq!(
        cells[0],
        Cell {
            id: "art",
            value: Some(&json!("img-42"))
        }
    );
    assert_eq!(cells[2].value, Some(&json!(["print-b", "print-a"])));
    assert_eq!(serde_json::to_value(&design).unwrap(), doc);
    let mut prices = priced();
    prices["name"] = images()["name"].clone();
    assert!(parse(&prices).unwrap().project("main", &row).is_err());
}

#[test]
fn invalid_revisions_leave_the_last_valid_draft_usable() {
    let draft = parse(&extended()).unwrap();
    let previous = serde_json::to_value(&draft).unwrap();
    for (path, bad) in [
        ("/collections/0/fields/2/kind/currency", json!("EUR")),
        ("/collections/0/fields/2/id", json!("other")),
        ("/collections/0/fields/2/kind", json!({"type":"text"})),
        ("/collections/0/fields/2/required", json!(true)),
        ("/collections/0/fields/0/required", json!(false)),
    ] {
        let mut doc = extended();
        *doc.pointer_mut(path).unwrap() = bad;
        doc["views"][0]["actions"] = json!([]);
        let incompatible = parse(&doc).unwrap();
        assert!(draft.revise(doc.to_string().as_bytes()).is_err());
        assert!(draft.restore(&incompatible).is_err());
    }
    let mut required = extended();
    required["collections"][0]["fields"][4]["required"] = json!(true);
    let original = parse(&priced()).unwrap();
    assert!(original.revise(required.to_string().as_bytes()).is_err());
    assert!(draft.revise(priced().to_string().as_bytes()).is_err());
    assert!(original.restore(&draft).is_err());
    let mut dropped = extended();
    dropped["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .remove(2);
    assert!(draft.revise(dropped.to_string().as_bytes()).is_err());
    assert_eq!(serde_json::to_value(draft).unwrap(), previous);
}

#[test]
fn accepts_only_the_named_json_shape() {
    let doc = priced();
    let positional = json!([1, doc["name"], doc["collections"], doc["views"]]);
    assert!(parse(&positional).is_err());
    let mut wrapped = priced();
    wrapped["views"][0]["layout"] = json!({"table":null});
    assert!(parse(&wrapped).is_err());
    let mut nested = priced();
    nested["collections"][0]["fields"][0] = json!(["item","Item",true,{"type":"text"}]);
    assert!(parse(&nested).is_err());
}

#[test]
fn rejects_ambiguous_or_unsupported_definitions_without_echoing_content() {
    for (path, bad) in [
        ("/format", json!(2)),
        ("/name", json!("  ")),
        ("/collections/0/id", json!("bad id")),
        ("/collections/0/fields/0/id", json!("cost")),
        ("/collections/0/fields/0/label", json!("")),
        ("/collections/0/fields/1/kind/currency", json!("usd")),
        (
            "/collections/0/fields/0/kind",
            json!({"type":"text","script":"marker"}),
        ),
        (
            "/collections/0/fields/0/kind",
            json!({"type":"javascript","body":"marker"}),
        ),
        ("/views/0/layout", json!("html")),
        ("/views/0/layout", json!("gallery")),
        ("/views/0/collection", json!("absent")),
        ("/views/0/fields", json!([])),
        ("/views/0/fields", json!(["item", "item"])),
        ("/views/0/fields", json!(["absent"])),
        ("/views/0/fields", json!(["cost", "star"])),
        (
            "/views/0/actions",
            json!([{"type":"create"},{"type":"create"}]),
        ),
        (
            "/views/0/actions",
            json!([{"type":"edit","script":"marker"}]),
        ),
        (
            "/views/0/actions",
            json!([{"type":"execute","source":"marker"}]),
        ),
        ("/views/0/actions/2/field", json!("item")),
        ("/views/0/actions/2/field", json!("missing")),
    ] {
        let mut doc = priced();
        *doc.pointer_mut(path).unwrap() = bad;
        let result = parse(&doc);
        assert!(result.is_err(), "accepted {path} in {doc}");
        assert!(!format!("{:?}", result.unwrap_err()).contains("marker"));
    }
    let mut doc = images();
    doc["collections"][0]["fields"][2]["kind"]["collection"] = json!("missing");
    assert_eq!(
        parse(&doc).unwrap_err().location,
        "collections[0].fields[2].kind.collection"
    );
    let mut doc = priced();
    doc["script"] = json!("marker");
    assert!(parse(&doc).is_err());
    let duplicate = priced()
        .to_string()
        .replacen('{', "{\"name\":\"duplicate\",", 1);
    assert!(Definition::parse(duplicate.as_bytes()).is_err());
    for key in ["collections", "views"] {
        let mut doc = priced();
        let duplicate = doc[key][0].clone();
        doc[key].as_array_mut().unwrap().push(duplicate);
        assert!(parse(&doc).is_err());
    }
}

#[test]
fn view_bindings_cannot_cross_collection_boundaries() {
    let mut doc = priced();
    doc["collections"]
        .as_array_mut()
        .unwrap()
        .push(images()["collections"][0].clone());
    doc["views"]
        .as_array_mut()
        .unwrap()
        .push(images()["views"][0].clone());
    doc["views"][1]["id"] = json!("proofs");
    let both = parse(&doc).unwrap();
    // A dropped ID could otherwise be reused for another collection in the
    // following revision and make the original view impossible to restore.
    let mut fewer = doc.clone();
    fewer["views"].as_array_mut().unwrap().remove(0);
    let single = parse(&fewer).unwrap();
    assert!(both.revise(fewer.to_string().as_bytes()).is_err());
    // Adding a view is safe if restoring the older layout keeps the new ID.
    assert_eq!(single.revise(doc.to_string().as_bytes()).unwrap(), both);
    let restored = both.restore(&single).unwrap();
    assert_eq!(restored.view("main").unwrap(), both.view("main").unwrap());
    both.check_successor(&restored).unwrap();
    assert!(single.restore(&both).is_err());
    let mut renamed = doc.clone();
    renamed["views"][0]["id"] = json!("replacement");
    assert!(both.revise(renamed.to_string().as_bytes()).is_err());
    let mut reordered = doc.clone();
    reordered["views"].as_array_mut().unwrap().reverse();
    reordered["collections"].as_array_mut().unwrap().reverse();
    let reordered = both.revise(reordered.to_string().as_bytes()).unwrap();
    assert_eq!(reordered.restore(&both).unwrap(), both);
    let mut wrong = doc.clone();
    wrong["views"][1]["fields"][1] = json!("cost");
    assert!(parse(&wrong).is_err());
    let mut rebound = doc.clone();
    rebound["views"][0] = doc["views"][1].clone();
    rebound["views"][0]["id"] = json!("main");
    assert!(parse(&rebound).is_ok());
    assert!(both.revise(rebound.to_string().as_bytes()).is_err());
    doc["views"][0]["actions"] = json!([{"type":"toggle","field":"star"}]);
    doc["views"][0]["fields"] = json!(["item"]);
    assert!(parse(&doc).is_err());
}

#[test]
fn rejects_malformed_records_and_distinguishes_zero_from_missing() {
    let bids = parse(&priced()).unwrap();
    let mut row = json!({"item":"Clamp","cost":300,"star":true,"delivery":0});
    assert_eq!(
        bids.project("main", &row).unwrap()[2].value,
        Some(&json!(0))
    );
    assert!(bids.project("other", &row).is_err());
    for (key, value) in [
        ("item", json!(false)),
        ("cost", json!(12.5)),
        ("delivery", Value::Null),
        ("star", json!(1)),
        ("extra", json!(true)),
    ] {
        let mut bad = row.clone();
        bad[key] = value;
        assert!(bids.project("main", &bad).is_err());
    }
    row.as_object_mut().unwrap().remove("item");
    assert!(bids.project("main", &row).is_err());
    let prints = parse(&images()).unwrap();
    for bad in [
        json!({"art":"https://example.invalid/photo","pass":1}),
        json!({"art":"../secret","pass":1}),
        json!({"art":"img","pass":1,"sources":["a","a"]}),
        json!({"art":"img","pass":"2"}),
        json!({"art":"img","pass":1,"sources":[1]}),
        json!({"art":"img","pass":1,"sources":[""]}),
    ] {
        assert!(prints.project("main", &bad).is_err());
    }
}

#[test]
fn restoring_long_labels_cannot_exceed_the_definition_limit() {
    let make = |count: usize, label: &str| {
        let mut doc = priced();
        let fields: Vec<_> = (0..count)
            .map(|i| json!({"id":format!("f{i}"),"required":false,"kind":{"type":"text"},"label":label}))
            .collect();
        for i in 1..MAX_GROUPS {
            doc["collections"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":format!("c{i}"),"fields":fields}));
        }
        doc
    };
    let earlier = parse(&make(36, &"\u{1f7e2}".repeat(80))).unwrap();
    let latest = make(MAX_FIELDS, &"a".repeat(80));
    let current = earlier.revise(latest.to_string().as_bytes()).unwrap();
    assert_eq!(
        current.restore(&earlier),
        Err(invalid("definition", "too large"))
    );
    assert_eq!(serde_json::to_value(current).unwrap(), latest);
}

#[test]
fn size_and_count_limits_are_inclusive() {
    let mut raw = priced().to_string().into_bytes();
    raw.resize(MAX_BYTES, b' ');
    let def = Definition::parse(&raw).unwrap();
    raw.push(b' ');
    assert!(Definition::parse(&raw).is_err());
    let mut row = json!({"item":"","cost":1,"star":true});
    let len = MAX_RECORD_BYTES - row.to_string().len();
    row["item"] = json!("a".repeat(len));
    assert!(def.project("main", &row).is_ok());
    row["item"] = json!("a".repeat(len + 1));
    assert!(def.project("main", &row).is_err());
    let mut doc = priced();
    for i in 4..=MAX_FIELDS {
        if i == MAX_FIELDS {
            assert!(parse(&doc).is_ok());
        }
        doc["collections"][0]["fields"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id":format!("f{i}"),"label":"Note","required":false,"kind":{"type":"text"}
            }));
    }
    assert!(parse(&doc).is_err());
    for key in ["views", "collections"] {
        let mut doc = priced();
        for i in 1..=MAX_GROUPS {
            if i == MAX_GROUPS {
                assert!(parse(&doc).is_ok());
            }
            let mut item = doc[key][0].clone();
            item["id"] = json!(format!("g{i}"));
            doc[key].as_array_mut().unwrap().push(item);
        }
        assert!(parse(&doc).is_err());
    }
}

#[test]
fn builder_review_distinguishes_new_fields_from_new_access_to_existing_fields() {
    let original = parse(&priced()).unwrap();
    let mut updated = extended();
    assert!(original.needs_review(&parse(&updated).unwrap()));
    updated["views"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(json!("delivery"));
    updated["views"].as_array_mut().unwrap().push(json!({
        "id":"summary","collection":"bids","layout":"list",
        "fields":["item","service"],"actions":[]
    }));
    let next = parse(&updated).unwrap();
    assert!(!original.needs_review(&next));
    assert!(next.needs_review(&original));
    updated["views"][1]["actions"] = json!([{"type":"edit"}]);
    let writable = parse(&updated).unwrap();
    assert!(next.needs_review(&writable));
    updated["views"][1]["fields"] = json!(["item", "service", "cost"]);
    assert!(writable.needs_review(&parse(&updated).unwrap()));
    let sample = parse(&images()).unwrap().sample();
    assert_eq!(
        sample["views"][0]["cells"],
        json!([
            {"field":"art","value":"sample_image"},
            {"field":"pass","value":3},
            {"field":"sources","value":[]}
        ])
    );
}
