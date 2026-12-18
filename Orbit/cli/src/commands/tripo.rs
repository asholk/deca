use super::{
    Context,
    daemon_client::DaemonClient,
    fal::{Args as FalArgs, FalCmd},
};
use crate::{config::Config, error::CliError};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;

#[derive(Debug, clap::Args)]
pub struct Args {
    /// Validate and print the model and payload without making a paid request.
    #[arg(long, global = true)]
    dry_run: bool,
    #[arg(long, global = true)]
    out: Option<PathBuf>,
    #[command(subcommand)]
    request: Request,
}

#[derive(Debug, clap::Subcommand, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Request {
    /// Tripo P2 from a text prompt.
    Text { prompt: String },
    /// Tripo P2 from a public HTTPS image URL.
    Image { url: String },
    /// Tripo H3.5 from 2-4 HTTPS views: front, left, back, right.
    Views {
        #[arg(num_args=2..=4)]
        urls: Vec<String>,
    },
}
fn valid_url(s: &str) -> bool {
    url::Url::parse(s).is_ok_and(|url| {
        url.scheme() == "https"
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
    })
}
impl Request {
    pub fn prepare(self) -> Result<(&'static str, Value), &'static str> {
        match self {
            Self::Text { prompt } if !prompt.trim().is_empty() => {
                Ok(("tripo3d/p2/text-to-3d", json!({"prompt":prompt})))
            }
            Self::Image { url } if valid_url(&url) => {
                Ok(("tripo3d/p2/image-to-3d", json!({"image_url":url})))
            }
            Self::Views { urls }
                if (2..=4).contains(&urls.len()) && urls.iter().all(|u| valid_url(u)) =>
            {
                Ok(("tripo3d/h3.5/multiview-to-3d", json!({"image_urls":urls})))
            }
            _ => Err("Provide a non-empty prompt, one HTTPS image or 2-4 HTTPS views"),
        }
    }
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    let (model, input) = args
        .request
        .prepare()
        .map_err(|e| CliError::Usage(e.into()))?;
    if args.dry_run {
        println!(
            "{}",
            json!({"provider":"fal","model":model,"input":input,"dry_run":true})
        );
        return Ok(());
    }
    super::fal::run(
        ctx,
        FalArgs {
            cmd: FalCmd::Run {
                model: model.into(),
                input: Some(input.to_string()),
                input_file: None,
                out: args.out,
            },
        },
    )
    .await
}

pub async fn status(ctx: &Context) -> Result<(), CliError> {
    let cfg = Config::load_or_create(&ctx.config_dir)?;
    let check = DaemonClient::new(&cfg)?.health().await;
    let key = crate::fal::key_status(&ctx.config_dir).configured;
    println!(
        "{}",
        json!({"orbit_media":check.is_ok(),"fal_configured":key,"tripo_via_fal":key})
    );
    check.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn payloads() {
        let r: Request = serde_json::from_value(
            json!({"kind":"views","urls":["https://example.org/a","https://example.org/b"]}),
        )
        .unwrap();
        let (endpoint, input) = r.prepare().unwrap();
        assert_eq!(endpoint, "tripo3d/h3.5/multiview-to-3d");
        assert_eq!(input["image_urls"][0], "https://example.org/a");
        assert!(
            Request::Text {
                prompt: "  ".into()
            }
            .prepare()
            .is_err()
        );
        assert!(
            Request::Image {
                url: "file:///secret".into()
            }
            .prepare()
            .is_err()
        );
        assert!(Request::Views { urls: vec![] }.prepare().is_err());
    }
}
