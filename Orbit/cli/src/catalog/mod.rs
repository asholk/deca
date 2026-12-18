// Model catalog: embedded catalog/models.json (fallback) + server catalog cache, serde types,
// validation and hold estimate (rules: catalog/README.md, reference: catalog/test/helpers.ts).
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::RwLock;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::ApiError;
use crate::wire::CatalogCached;

/// catalog/models.json at build time (path relative to this file).
pub const MODELS_JSON: &str = include_str!("../../../catalog/models.json");

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub version: String,
    pub currency: String,
    pub models: Vec<Model>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub title: String,
    pub vendor: String,
    /// "image" | "video"
    pub kind: String,
    /// "images.generations" | "videos"
    pub endpoint: String,
    #[serde(rename = "description_ru")]
    pub description_ru: String,
    pub params: Vec<ParamSpec>,
    #[serde(default)]
    pub rules: Vec<Rule>,
    pub pricing: Pricing,
    pub limits: Limits,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParamSpec {
    pub name: String,
    /// "string" | "integer" | "number" | "boolean" | "image" | "image[]"
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(rename = "label_ru")]
    pub label_ru: String,
    #[serde(rename = "hint_ru", default, skip_serializing_if = "Option::is_none")]
    pub hint_ru: Option<String>,
    #[serde(rename = "enum", default, skip_serializing_if = "Option::is_none")]
    pub enum_values: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_default: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_items: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub only_with: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_with: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub switches_endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wire: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub presets: Option<Vec<Value>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    pub when: RuleWhen,
    pub then: RuleThen,
    #[serde(rename = "message_ru")]
    pub message_ru: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleWhen {
    pub param: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub present: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub equals: Option<Value>,
    #[serde(rename = "in", default, skip_serializing_if = "Option::is_none")]
    pub in_values: Option<Vec<Value>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleThen {
    pub param: String,
    #[serde(rename = "in", default, skip_serializing_if = "Option::is_none")]
    pub in_values: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub present: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_to: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pricing {
    /// "image" | "second"
    pub unit: String,
    /// tier -> Money string.
    pub tiers: BTreeMap<String, String>,
    /// "resolution_param" | "longest_edge"
    pub tier_rule: String,
    pub tier_param: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge_thresholds: Option<Map<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_video_billed: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_n: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_reference_images: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_reference_bytes_total: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_timeout_seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_duration_seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_duration_seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_prompt_bytes: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_prompt_chars: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_always_on: Option<bool>,
}

/// One validation problem (codes shared with catalog/test/helpers.ts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub param: Option<String>,
    pub message: String,
}

/// Parses the embedded catalog.
pub fn embedded() -> anyhow::Result<Catalog> {
    Ok(serde_json::from_str(MODELS_JSON)?)
}

impl Catalog {
    pub fn model(&self, id: &str) -> Option<&Model> {
        self.models.iter().find(|m| m.id == id)
    }
}

/// Maximum prompt size in bytes (implicit `prompt` parameter, see docs/decisions.md / notes).
pub const MAX_PROMPT_BYTES: usize = 40_000;

impl Catalog {
    /// Typed catalog from the server response (`GET /api/catalog` = models.json + `version`).
    pub fn from_response(resp: &crate::wire::CatalogResponse) -> Result<Catalog, ApiError> {
        let mut obj = resp.extra.clone();
        obj.insert("version".into(), Value::String(resp.version.clone()));
        let models = serde_json::to_value(&resp.models).map_err(|e| internal(format!("каталог моделей: {e}")))?;
        obj.insert("models".into(), models);
        obj.entry("currency").or_insert_with(|| Value::String("USD".into()));
        serde_json::from_value(Value::Object(obj)).map_err(|e| internal(format!("каталог моделей: {e}")))
    }
}

fn internal(msg: impl Into<String>) -> ApiError {
    ApiError::new(crate::error::ErrorCode::InternalError, msg)
}

/// JS-like equality: numbers compare by value (`1` == `1.0`), everything else structurally.
fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        _ => a == b,
    }
}

fn includes(list: &[Value], v: &Value) -> bool {
    list.iter().any(|x| json_eq(x, v))
}

/// `matchesWhen` of the reference: `present` is checked first, then `equals`, then `in`.
fn matches_when(when: &RuleWhen, value: Option<&Value>) -> bool {
    if let Some(present) = when.present {
        return value.is_some_and(|v| !v.is_null()) == present;
    }
    if let Some(eq) = &when.equals {
        return value.is_some_and(|v| json_eq(v, eq));
    }
    if let Some(list) = &when.in_values {
        return value.is_some_and(|v| includes(list, v));
    }
    false
}

/// Effective values: request -> `rules[].then.defaultTo` -> `params[].default`.
pub fn effective_values(model: &Model, params: &Map<String, Value>) -> Result<Map<String, Value>, ApiError> {
    let mut eff = params.clone();
    for rule in &model.rules {
        let Some(default_to) = &rule.then.default_to else { continue };
        if eff.contains_key(&rule.then.param) {
            continue;
        }
        let probe = eff
            .get(&rule.when.param)
            .cloned()
            .or_else(|| model.params.iter().find(|p| p.name == rule.when.param).and_then(|p| p.default.clone()));
        if matches_when(&rule.when, probe.as_ref()) {
            eff.insert(rule.then.param.clone(), default_to.clone());
        }
    }
    for p in &model.params {
        if !eff.contains_key(&p.name) {
            if let Some(d) = &p.default {
                eff.insert(p.name.clone(), d.clone());
            }
        }
    }
    Ok(eff)
}

fn type_ok(kind: &str, v: &Value) -> bool {
    match kind {
        "string" => v.is_string(),
        "integer" => v.as_f64().is_some_and(|f| f.is_finite() && f.fract() == 0.0),
        "number" => v.is_number(),
        "boolean" => v.is_boolean(),
        "image" => v.as_str().is_some_and(|s| !s.is_empty()),
        "image[]" => v.as_array().is_some_and(|a| a.iter().all(|x| x.as_str().is_some_and(|s| !s.is_empty()))),
        _ => false,
    }
}

fn issue(code: &str, param: Option<&str>, message: String) -> Issue {
    Issue { code: code.to_string(), param: param.map(str::to_string), message }
}

/// Checks the implicit `prompt` parameter value (when present).
fn check_prompt(model: &Model, v: &Value) -> Option<Issue> {
    let Some(s) = v.as_str() else {
        return Some(issue("type_mismatch", Some("prompt"), "Промпт должен быть строкой".into()));
    };
    let max_bytes = model.limits.max_prompt_bytes.map_or(MAX_PROMPT_BYTES, |m| (m as usize).min(MAX_PROMPT_BYTES));
    if s.len() > max_bytes {
        return Some(issue("out_of_range", Some("prompt"), format!("Промпт длиннее {max_bytes} байт")));
    }
    if let Some(max_chars) = model.limits.max_prompt_chars {
        if s.chars().count() > max_chars as usize {
            return Some(issue("out_of_range", Some("prompt"), format!("Промпт длиннее {max_chars} символов")));
        }
    }
    None
}

/// First problem of one provided parameter (reference order: type, enum, range, pattern, items).
fn check_param(spec: &ParamSpec, v: &Value) -> Option<Issue> {
    let name = spec.name.as_str();
    if !type_ok(&spec.kind, v) {
        return Some(issue("type_mismatch", Some(name), format!("Параметр «{name}»: неверный тип значения")));
    }
    if let Some(list) = &spec.enum_values {
        if !includes(list, v) {
            return Some(issue("not_in_enum", Some(name), format!("Параметр «{name}»: значение не из списка допустимых")));
        }
    }
    if let Some(f) = v.as_f64() {
        if spec.min.is_some_and(|m| f < m) || spec.max.is_some_and(|m| f > m) {
            return Some(issue("out_of_range", Some(name), format!("Параметр «{name}»: значение вне допустимого диапазона")));
        }
    }
    if let (Some(pattern), Some(s)) = (&spec.pattern, v.as_str()) {
        if !pattern::is_match(pattern, s).unwrap_or(true) {
            return Some(issue("pattern_mismatch", Some(name), format!("Параметр «{name}»: неверный формат значения")));
        }
    }
    if spec.kind == "image[]" {
        if let (Some(max), Some(arr)) = (spec.max_items, v.as_array()) {
            if arr.len() > max as usize {
                return Some(issue("too_many_items", Some(name), format!("Параметр «{name}»: не более {max} элементов")));
            }
        }
    }
    None
}

/// Ok(()) or Err(issues). Prompt is implicitly required (string, max 40000 bytes).
///
/// Mirrors `validateRequest` of catalog/test/helpers.ts stage by stage (per-parameter checks, required,
/// onlyWith/notWith, rules); the first issue of the returned list is the reference's error code.
/// `unknown_model` is the caller's concern (it already holds a `Model`).
pub fn validate(model: &Model, params: &Map<String, Value>) -> Result<Result<(), Vec<Issue>>, ApiError> {
    let mut issues: Vec<Issue> = Vec::new();

    // Stage 1: every provided parameter.
    for (name, v) in params {
        if name == "prompt" {
            if let Some(i) = check_prompt(model, v) {
                issues.push(i);
            }
            continue;
        }
        match model.params.iter().find(|p| &p.name == name) {
            None => issues.push(issue("unknown_param", Some(name), format!("Неизвестный параметр «{name}»"))),
            Some(spec) => {
                if let Some(i) = check_param(spec, v) {
                    issues.push(i);
                }
            }
        }
    }
    if !issues.is_empty() {
        return Ok(Err(issues));
    }

    // Stage 2: required parameters.
    if params.get("prompt").is_none() || params.get("prompt").and_then(Value::as_str) == Some("") {
        issues.push(issue("missing_required", Some("prompt"), "Нужен промпт".into()));
    }
    for p in &model.params {
        if p.required == Some(true) && !params.contains_key(&p.name) {
            issues.push(issue("missing_required", Some(&p.name), format!("Параметр «{}» обязателен", p.name)));
        }
    }
    if !issues.is_empty() {
        return Ok(Err(issues));
    }

    // Stage 3: onlyWith / notWith.
    for name in params.keys() {
        let Some(spec) = model.params.iter().find(|p| &p.name == name) else { continue };
        for need in spec.only_with.iter().flatten() {
            if !params.contains_key(need) {
                issues.push(issue("requires_param", Some(name), format!("Параметр «{name}» допустим только вместе с «{need}»")));
            }
        }
        for other in spec.not_with.iter().flatten() {
            if params.contains_key(other) {
                issues.push(issue("conflicting_params", Some(name), format!("Параметр «{name}» несовместим с «{other}»")));
            }
        }
    }
    if !issues.is_empty() {
        return Ok(Err(issues));
    }

    // Stage 4: cross-parameter rules on effective values.
    let eff = effective_values(model, params)?;
    for rule in &model.rules {
        if !matches_when(&rule.when, eff.get(&rule.when.param)) {
            continue;
        }
        let t = &rule.then;
        if let Some(list) = &t.in_values {
            if !eff.get(&t.param).is_some_and(|v| includes(list, v)) {
                issues.push(issue("rule_violation", Some(&t.param), rule.message_ru.clone()));
                continue;
            }
        }
        if t.present == Some(true) && !params.contains_key(&t.param) {
            issues.push(issue("rule_violation", Some(&t.param), rule.message_ru.clone()));
        }
    }
    if issues.is_empty() { Ok(Ok(())) } else { Ok(Err(issues)) }
}

/// Endpoint of a request: "images.edits" when a parameter with `switchesEndpoint` is set.
pub fn resolve_endpoint<'a>(model: &'a Model, params: &Map<String, Value>) -> &'a str {
    for p in &model.params {
        if let Some(e) = &p.switches_endpoint {
            if params.contains_key(&p.name) {
                return e;
            }
        }
    }
    &model.endpoint
}

/// Maximum cost (hold) in micro-dollars.
///
/// image: `n x price(tier)`; unset tier value without default -> most expensive tier.
/// video: `ceil(duration x price(resolution))`.
pub fn estimate_micros(model: &Model, params: &Map<String, Value>) -> Result<i64, ApiError> {
    let pr = &model.pricing;
    let eff = effective_values(model, params)?;
    let mut tier_micro: BTreeMap<&str, i64> = BTreeMap::new();
    for (k, v) in &pr.tiers {
        let m = crate::money::parse(v).map_err(|_| internal(format!("Каталог: неверная цена «{v}» у тарифа {k}")))?;
        tier_micro.insert(k.as_str(), m);
    }
    let max_tier = tier_micro.values().copied().max().ok_or_else(|| internal("Каталог: у модели нет тарифов"))?;

    let mut unit_price = max_tier;
    let val = eff.get(&pr.tier_param);
    match pr.tier_rule.as_str() {
        "resolution_param" => {
            if let Some(m) = val.and_then(Value::as_str).and_then(|s| tier_micro.get(s)) {
                unit_price = *m;
            }
        }
        "longest_edge" => {
            if let Some(size) = val.and_then(Value::as_str) {
                let mut edge = f64::NEG_INFINITY;
                for part in size.split('x') {
                    match part.trim().parse::<f64>() {
                        Ok(f) => edge = edge.max(f),
                        Err(_) => {
                            edge = f64::NAN;
                            break;
                        }
                    }
                }
                // Tiers by ascending threshold; tiers without a threshold go last.
                let mut ordered: Vec<(&str, Option<f64>)> = pr
                    .tiers
                    .keys()
                    .map(|k| (k.as_str(), pr.edge_thresholds.as_ref().and_then(|t| t.get(k)).and_then(Value::as_f64)))
                    .collect();
                ordered.sort_by(|a, b| match (a.1, b.1) {
                    (Some(x), Some(y)) => x.partial_cmp(&y).unwrap_or(std::cmp::Ordering::Equal),
                    (Some(_), None) => std::cmp::Ordering::Less,
                    (None, Some(_)) => std::cmp::Ordering::Greater,
                    (None, None) => std::cmp::Ordering::Equal,
                });
                let mut chosen = ordered.last().map(|t| t.0);
                for (name, limit) in &ordered {
                    if limit.is_some_and(|l| edge <= l) {
                        chosen = Some(name);
                        break;
                    }
                }
                if let Some(m) = chosen.and_then(|c| tier_micro.get(c)) {
                    unit_price = *m;
                }
            }
        }
        other => return Err(internal(format!("Каталог: неизвестное правило тарифа «{other}»"))),
    }

    if pr.unit == "image" {
        let n = eff.get("n").and_then(Value::as_i64).unwrap_or(1);
        return Ok(n.saturating_mul(unit_price));
    }
    let duration = eff
        .get("duration")
        .cloned()
        .or_else(|| model.limits.max_duration_seconds.map(Value::from))
        .ok_or_else(|| internal("Нужна длительность видео"))?;
    if let Some(d) = duration.as_i64() {
        Ok(d.saturating_mul(unit_price))
    } else if let Some(d) = duration.as_f64() {
        Ok((d * unit_price as f64).ceil() as i64)
    } else {
        Err(internal("Длительность видео должна быть числом"))
    }
}

/// Minimal regular-expression matcher for catalog `pattern` values (no `regex` dependency).
///
/// Supported: `^`, `$`, `.`, literals, escapes (`\d \w \s \D \W \S` and escaped punctuation), character
/// classes with ranges / negation, quantifiers `* + ? {n} {n,} {n,m}`. Groups and alternation are
/// unsupported: `is_match` returns `None` (callers treat that as "no restriction"; the server still
/// validates).
mod pattern {
    #[derive(Debug, Clone)]
    enum Atom {
        Any,
        Lit(char),
        Class { neg: bool, items: Vec<(char, char)> },
    }

    #[derive(Debug, Clone)]
    struct Node {
        atom: Atom,
        min: usize,
        max: usize,
    }

    fn escape_class(c: char) -> Option<(bool, Vec<(char, char)>)> {
        let digits = vec![('0', '9')];
        let word = vec![('a', 'z'), ('A', 'Z'), ('0', '9'), ('_', '_')];
        let space = vec![(' ', ' '), ('\t', '\r')];
        match c {
            'd' => Some((false, digits)),
            'D' => Some((true, digits)),
            'w' => Some((false, word)),
            'W' => Some((true, word)),
            's' => Some((false, space)),
            'S' => Some((true, space)),
            _ => None,
        }
    }

    struct Parsed {
        start: bool,
        end: bool,
        nodes: Vec<Node>,
    }

    fn parse(p: &str) -> Option<Parsed> {
        let chars: Vec<char> = p.chars().collect();
        let mut i = 0;
        let mut start = false;
        let mut end = false;
        let mut nodes: Vec<Node> = Vec::new();
        if chars.first() == Some(&'^') {
            start = true;
            i = 1;
        }
        while i < chars.len() {
            let c = chars[i];
            i += 1;
            let atom = match c {
                '$' if i == chars.len() => {
                    end = true;
                    break;
                }
                '(' | ')' | '|' | '^' | '$' => return None,
                '.' => Atom::Any,
                '\\' => {
                    let e = *chars.get(i)?;
                    i += 1;
                    match escape_class(e) {
                        Some((neg, items)) => Atom::Class { neg, items },
                        None => Atom::Lit(e),
                    }
                }
                '[' => {
                    let mut neg = false;
                    if chars.get(i) == Some(&'^') {
                        neg = true;
                        i += 1;
                    }
                    let mut items = Vec::new();
                    let mut first = true;
                    loop {
                        let c = *chars.get(i)?;
                        i += 1;
                        if c == ']' && !first {
                            break;
                        }
                        first = false;
                        let lo = if c == '\\' {
                            let e = *chars.get(i)?;
                            i += 1;
                            if let Some((n, its)) = escape_class(e) {
                                if n {
                                    return None;
                                }
                                items.extend(its);
                                continue;
                            }
                            e
                        } else {
                            c
                        };
                        if chars.get(i) == Some(&'-') && chars.get(i + 1).is_some_and(|c| *c != ']') {
                            let hi = chars[i + 1];
                            i += 2;
                            items.push((lo, hi));
                        } else {
                            items.push((lo, lo));
                        }
                    }
                    Atom::Class { neg, items }
                }
                other => Atom::Lit(other),
            };
            let (min, max) = match chars.get(i) {
                Some('*') => {
                    i += 1;
                    (0, usize::MAX)
                }
                Some('+') => {
                    i += 1;
                    (1, usize::MAX)
                }
                Some('?') => {
                    i += 1;
                    (0, 1)
                }
                Some('{') => {
                    let close = chars[i..].iter().position(|c| *c == '}')? + i;
                    let body: String = chars[i + 1..close].iter().collect();
                    i = close + 1;
                    match body.split_once(',') {
                        None => {
                            let n = body.trim().parse().ok()?;
                            (n, n)
                        }
                        Some((a, b)) => {
                            let lo = a.trim().parse().ok()?;
                            let hi = if b.trim().is_empty() { usize::MAX } else { b.trim().parse().ok()? };
                            (lo, hi)
                        }
                    }
                }
                _ => (1, 1),
            };
            nodes.push(Node { atom, min, max });
        }
        Some(Parsed { start, end, nodes })
    }

    fn atom_matches(a: &Atom, c: char) -> bool {
        match a {
            Atom::Any => c != '\n',
            Atom::Lit(l) => *l == c,
            Atom::Class { neg, items } => items.iter().any(|(lo, hi)| *lo <= c && c <= *hi) != *neg,
        }
    }

    fn match_here(nodes: &[Node], s: &[char], end: bool) -> bool {
        let Some((node, rest)) = nodes.split_first() else {
            return !end || s.is_empty();
        };
        let mut count = 0;
        while count < node.max && count < s.len() && atom_matches(&node.atom, s[count]) {
            count += 1;
        }
        loop {
            if count >= node.min && match_here(rest, &s[count..], end) {
                return true;
            }
            if count == 0 || count <= node.min {
                return false;
            }
            count -= 1;
        }
    }

    /// `None` when the pattern uses unsupported syntax.
    pub fn is_match(pattern: &str, s: &str) -> Option<bool> {
        let parsed = parse(pattern)?;
        let chars: Vec<char> = s.chars().collect();
        if parsed.start {
            return Some(match_here(&parsed.nodes, &chars, parsed.end));
        }
        Some((0..=chars.len()).any(|i| match_here(&parsed.nodes, &chars[i..], parsed.end)))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn size_pattern() {
            let p = "^[1-9][0-9]*x[1-9][0-9]*$";
            assert_eq!(is_match(p, "1024x1024"), Some(true));
            assert_eq!(is_match(p, "3840x2160"), Some(true));
            assert_eq!(is_match(p, "0x10"), Some(false));
            assert_eq!(is_match(p, "1024"), Some(false));
            assert_eq!(is_match(p, "1024x"), Some(false));
            assert_eq!(is_match(p, "a1024x1024"), Some(false));
            assert_eq!(is_match(p, "1024x1024 "), Some(false));
        }

        #[test]
        fn misc() {
            assert_eq!(is_match(r"^\d{2,3}$", "12"), Some(true));
            assert_eq!(is_match(r"^\d{2,3}$", "1"), Some(false));
            assert_eq!(is_match(r"^\d{2,3}$", "1234"), Some(false));
            assert_eq!(is_match("ab", "xxabxx"), Some(true));
            assert_eq!(is_match("^(a|b)$", "a"), None);
        }
    }
}

/// Server catalog cache (catalog.json in the config dir, ETag revalidation).
pub struct CatalogCache {
    path: PathBuf,
    current: RwLock<Option<CatalogCached>>,
}

fn now_rfc3339() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

impl CatalogCache {
    /// Loads `path` (best effort: a missing or corrupt file means "no cache yet").
    pub fn new(path: PathBuf) -> Self {
        let loaded = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<CatalogCached>(&t).ok());
        CatalogCache { path, current: RwLock::new(loaded) }
    }

    /// Last known catalog without network.
    pub fn cached(&self) -> Option<CatalogCached> {
        self.current.read().ok().and_then(|c| c.clone())
    }

    /// Cached catalog, or the embedded one (marked `stale`) when nothing was fetched yet.
    pub fn cached_or_embedded(&self) -> anyhow::Result<CatalogCached> {
        if let Some(c) = self.cached() {
            return Ok(c);
        }
        let mut catalog: crate::wire::CatalogResponse = serde_json::from_str(MODELS_JSON)?;
        if catalog.version.is_empty() {
            catalog.version = "embedded".into();
        }
        Ok(CatalogCached { catalog, fetched_at: now_rfc3339(), stale: true })
    }

    /// Typed view of `cached_or_embedded()`.
    pub fn typed(&self) -> anyhow::Result<Catalog> {
        let c = self.cached_or_embedded()?;
        Catalog::from_response(&c.catalog).map_err(|e| anyhow::anyhow!("{e}"))
    }

    fn store(&self, value: CatalogCached) {
        // Persisting is best effort: a read-only config dir must not break generation.
        if let Err(e) = self.persist(&value) {
            tracing::warn!("catalog cache: не удалось сохранить {}: {e}", self.path.display());
        }
        if let Ok(mut cur) = self.current.write() {
            *cur = Some(value);
        }
    }

    fn persist(&self, value: &CatalogCached) -> std::io::Result<()> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec(value)?)?;
        std::fs::rename(&tmp, &self.path)
    }

    /// Revalidates with the server (If-None-Match) and returns the current catalog.
    ///
    /// 304 -> cached copy with a new `fetchedAt`. Transport failure / 5xx with a cached copy -> that copy
    /// with `stale: true` (no error). Other errors (401, ...) are returned.
    pub async fn refresh(&self, api: &dyn crate::client::ServerApi, access_token: &str) -> Result<CatalogCached, ApiError> {
        let cached = self.cached();
        let etag = cached.as_ref().map(|c| format!("\"{}\"", c.catalog.version));
        match api.catalog(access_token, etag.as_deref()).await {
            Ok(Some(catalog)) => {
                let fresh = CatalogCached { catalog, fetched_at: now_rfc3339(), stale: false };
                self.store(fresh.clone());
                Ok(fresh)
            }
            Ok(None) => match cached {
                Some(mut c) => {
                    c.fetched_at = now_rfc3339();
                    c.stale = false;
                    self.store(c.clone());
                    Ok(c)
                }
                None => Err(internal("Сервер ответил 304, но локального каталога нет")),
            },
            Err(e) if e.status == 0 || e.status >= 500 => match cached {
                Some(mut c) => {
                    c.stale = true;
                    Ok(c)
                }
                None => Err(e),
            },
            Err(e) => Err(e),
        }
    }
}
