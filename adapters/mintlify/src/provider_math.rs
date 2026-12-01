//! Retains the KaTeX CSS and fonts that style Mintlify's server-rendered formulas.

use crate::{Error, output::Output};
use gazette_core::publication::routing::PublicBaseUrl;

const FONTS_PATH: &str = "gazette-provider-math";
const STYLESHEET: &str = include_str!("../vendor/katex-0.16.47/katex.min.css");
const STYLESHEET_LICENSE: &str = include_str!("../vendor/katex-0.16.47/LICENSE");
const FONT_LICENSE: &str = include_str!("../vendor/katex-0.16.47/fonts/OFL.txt");

macro_rules! woff2_fonts {
    ($($name:literal),+ $(,)?) => {
        &[$((
            $name,
            include_bytes!(concat!("../vendor/katex-0.16.47/fonts/KaTeX_", $name, ".woff2")),
        )),+]
    };
}

const FONTS: &[(&str, &[u8])] = woff2_fonts![
    "AMS-Regular",
    "Caligraphic-Bold",
    "Caligraphic-Regular",
    "Fraktur-Bold",
    "Fraktur-Regular",
    "Main-Bold",
    "Main-BoldItalic",
    "Main-Italic",
    "Main-Regular",
    "Math-BoldItalic",
    "Math-Italic",
    "SansSerif-Bold",
    "SansSerif-Italic",
    "SansSerif-Regular",
    "Script-Regular",
    "Size1-Regular",
    "Size2-Regular",
    "Size3-Regular",
    "Size4-Regular",
    "Typewriter-Regular",
];

pub(super) fn add(output: &mut Output, public_base: Option<&PublicBaseUrl>) -> Result<(), Error> {
    let address = public_base
        .map(|base| url::Url::parse(base.as_str()))
        .transpose()
        .map_err(|_| crate::invalid("gazette-provider-math.css", "invalid public base URL"))?;
    let mount = address.as_ref().map_or("/", url::Url::path);
    let mut css = format!("/*!\n{STYLESHEET_LICENSE}\n{FONT_LICENSE}*/\n{STYLESHEET}");
    for (name, bytes) in FONTS {
        let font = format!("KaTeX_{name}");
        let relative = format!("fonts/{font}");
        let sources = format!(
            "url({relative}.woff2) format(\"woff2\"),url({relative}.woff) format(\"woff\"),url({relative}.ttf) format(\"truetype\")"
        );
        let path = format!("{FONTS_PATH}/{font}.woff2");
        // Mintlify embeds this stylesheet across routes. Use the same mount from every page.
        css = css.replace(
            &sources,
            &format!("url(\"{mount}{path}\") format(\"woff2\")"),
        );
        output.add(&path, bytes)?;
    }
    output.add_owned("gazette-provider-math.css", css.into_bytes())
}
