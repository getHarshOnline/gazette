//! Validated external HTTPS addresses shared by navigation and account display.

use serde::{Deserialize, Serialize};

/// An absolute, credential-free HTTPS address retained as declared.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(try_from = "String")]
#[schemars(with = "String", extend("pattern" = "^[Hh][Tt][Tt][Pp][Ss]://"))]
pub struct HttpsAddress(String);

impl HttpsAddress {
    /// The declared address for use in an ordinary link.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for HttpsAddress {
    type Error = &'static str;

    fn try_from(address: String) -> Result<Self, Self::Error> {
        if address
            .get(..8)
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
            && super::repositories::valid(&address)
        {
            Ok(Self(address))
        } else {
            Err("expected an absolute HTTPS URL without credentials")
        }
    }
}
