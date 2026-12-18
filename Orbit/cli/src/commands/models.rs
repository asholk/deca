// argolink models [--kind image|video].
use super::Context;
use super::daemon_client::load_catalog;
use crate::catalog::{Catalog, Model, ParamSpec};
use crate::error::CliError;
use crate::output::{self, render_table, short_usd};

#[derive(Debug, clap::Args)]
pub struct Args {
    /// Тип моделей: image или video.
    #[arg(long, value_name = "image|video")]
    pub kind: Option<String>,
}

/// "$0.015–0.02 / изобр." or "$0.0874–0.483 / сек".
pub fn price_hint(model: &Model) -> String {
    let micros: Vec<i64> = model.pricing.tiers.values().filter_map(|v| crate::money::parse(v).ok()).collect();
    let (Some(min), Some(max)) = (micros.iter().min(), micros.iter().max()) else { return "—".into() };
    let unit = if model.pricing.unit == "second" { "сек" } else { "изобр." };
    if min == max {
        format!("{} / {unit}", short_usd(*min))
    } else {
        format!("{}–{} / {unit}", short_usd(*min), short_usd(*max).trim_start_matches('$'))
    }
}

fn value_text(v: &serde_json::Value) -> String {
    v.as_str().map_or_else(|| v.to_string(), str::to_string)
}

fn param_text(p: &ParamSpec) -> String {
    if let Some(values) = &p.enum_values {
        let shown: Vec<String> = values.iter().take(6).map(value_text).collect();
        let more = if values.len() > 6 { "|…" } else { "" };
        return format!("{}={}{more}", p.name, shown.join("|"));
    }
    match (p.min, p.max) {
        (Some(lo), Some(hi)) => format!("{}({}–{})", p.name, lo, hi),
        _ => p.name.clone(),
    }
}

/// Main parameters of a model (reference-image fields are summarized as "ref").
pub fn params_hint(model: &Model) -> String {
    let mut parts: Vec<String> =
        model.params.iter().filter(|p| p.kind != "image" && p.kind != "image[]").map(param_text).collect();
    if model.params.iter().any(|p| p.kind == "image" || p.kind == "image[]") {
        parts.push("ref".into());
    }
    parts.join(", ")
}

/// Models of `kind` (all when None), in catalog order.
pub fn select<'a>(catalog: &'a Catalog, kind: Option<&str>) -> Vec<&'a Model> {
    catalog.models.iter().filter(|m| kind.is_none_or(|k| m.kind == k)).collect()
}

pub fn render(models: &[&Model]) -> String {
    let rows: Vec<Vec<String>> = models
        .iter()
        .map(|m| vec![m.id.clone(), m.kind.clone(), m.title.clone(), price_hint(m), params_hint(m)])
        .collect();
    render_table(&["МОДЕЛЬ", "ТИП", "НАЗВАНИЕ", "ЦЕНА", "ПАРАМЕТРЫ"], &rows)
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    if let Some(k) = args.kind.as_deref() {
        if k != "image" && k != "video" {
            return Err(CliError::Usage(format!("Неизвестный тип «{k}»: допустимо image или video")));
        }
    }
    let catalog = load_catalog(&ctx.config_dir)?;
    let models = select(&catalog, args.kind.as_deref());
    if ctx.json {
        output::print_json(&serde_json::json!({ "version": catalog.version, "models": models }));
    } else if models.is_empty() {
        println!("Моделей не найдено.");
    } else {
        println!("{}", render(&models));
    }
    Ok(())
}
