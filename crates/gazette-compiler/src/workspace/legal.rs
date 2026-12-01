//! Explicit owner-held legal sources and their independent publication outputs.

use std::collections::{BTreeMap, BTreeSet};

use gazette_core::{
    publication::{Principal, routing::RoutePath},
    source::EntryPath,
};
use serde::{Deserialize, Serialize};

use super::{Brand, Diagnostic, Key, Source, resolve::report};

/// One retained legal source selected for one explicitly identified site output.
/// Source identity and entry never supply a site, route, controller or approval.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct LegalBinding {
    /// Exact configured capture source, independently of its native location.
    pub source: Key,
    /// Confined capture-relative document entry; not a public or corpus route.
    pub entry: EntryPath,
    /// Expected identity in the retained owner's reduced source metadata.
    pub source_content: Key,
    /// Explicit identity of this publication's composed legal page.
    pub id: Key,
    /// Explicit site-relative output route, without a filename-derived default.
    pub route: RoutePath,
    /// Released old addresses on the same site that redirect to `route`, with
    /// the same meaning and whole-graph checks as an authored route's aliases.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<RoutePath>,
    /// Closed output purpose; legal composition cannot create an article or container.
    pub family: LegalFamily,
}

/// Legal-source composition supplies only ordinary Utility pages.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum LegalFamily {
    /// Structural legal copy, not an article, collection or journey.
    Utility,
}

/// A declared owner supplies both source files and its public rights address once.
#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct OwnerLegalPair {
    /// Existing person or organization responsible for the retained copy.
    pub(super) owner: Key,
    /// Exact source containing both legal entries.
    pub(super) source: Key,
    /// Public rights-enquiry address supplied to sites that select this pair.
    rights: String,
    /// Exact retained terms entry and content identity.
    terms: LegalEntry,
    /// Exact retained privacy entry and content identity.
    privacy: LegalEntry,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct LegalEntry {
    /// Confined source-relative entry.
    entry: EntryPath,
    /// Expected content identity in the source entry's legal metadata.
    source_content: Key,
}

/// Select a legal pair with optional site-specific output coordinates.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct LegalPairSelection {
    /// Principal whose declared legal pair supplies the text and rights address.
    pub owner: Key,
    /// Optional override for the usual site terms output.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terms: Option<LegalPageOverride>,
    /// Optional override for the usual site privacy output.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub privacy: Option<LegalPageOverride>,
}

/// Site-specific identity and addresses for one page from a legal pair.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct LegalPageOverride {
    /// A fixed content identity when the site's existing identity differs from the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<Key>,
    /// Canonical route instead of the conventional route for this legal page kind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<RoutePath>,
    /// Released old addresses redirecting to this canonical route.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<RoutePath>,
}

pub(super) fn bind_pairs(
    pairs: Vec<OwnerLegalPair>,
    principals: &BTreeMap<Key, Principal>,
    sources: &BTreeMap<Key, Source>,
    brands: &mut BTreeMap<Key, Brand>,
    errors: &mut Vec<Diagnostic>,
) {
    let mut by_owner = BTreeMap::new();
    for pair in &pairs {
        let field = format!("legal_pairs[{:?}]", pair.owner.as_str());
        for (key, name, known) in [
            (&pair.owner, "owner", principals.contains_key(&pair.owner)),
            (&pair.source, "source", sources.contains_key(&pair.source)),
        ] {
            if !known {
                report(
                    errors,
                    "workspace_reference",
                    &format!("{field}.{name}"),
                    Some(key),
                );
            }
        }
        if !super::brands::valid_contact(&pair.rights) {
            report(
                errors,
                "workspace_publication_contact",
                &format!("{field}.rights"),
                Some(&pair.owner),
            );
        }
        if pair.terms.entry == pair.privacy.entry
            || pair.terms.source_content == pair.privacy.source_content
        {
            report(
                errors,
                "workspace_legal_binding_duplicate",
                &field,
                Some(&pair.owner),
            );
        }
        if by_owner.insert(&pair.owner, pair).is_some() {
            report(
                errors,
                "workspace_duplicate",
                "legal_pairs.owner",
                Some(&pair.owner),
            );
        }
    }
    for publication in brands
        .values_mut()
        .flat_map(|brand| &mut brand.publications)
    {
        let Some(selection) = &publication.legal_pair else {
            continue;
        };
        let field = format!(
            "brands.publications[{:?}].legal_pair",
            publication.site.as_str()
        );
        let Some(pair) = by_owner.get(&selection.owner) else {
            report(
                errors,
                "workspace_reference",
                &format!("{field}.owner"),
                Some(&selection.owner),
            );
            continue;
        };
        if !publication.legal.is_empty() {
            report(
                errors,
                "workspace_legal_pair_conflict",
                &field,
                Some(&publication.site),
            );
            continue;
        }
        if publication
            .contacts
            .rights
            .as_ref()
            .is_some_and(|rights| rights != &pair.rights)
        {
            report(
                errors,
                "workspace_legal_pair_conflict",
                &format!("{field}.rights"),
                Some(&publication.site),
            );
            continue;
        }
        publication.contacts.rights = Some(pair.rights.clone());
        let (_, site) = publication
            .site
            .as_str()
            .split_once(':')
            .expect("site identity is namespaced");
        publication.legal = [
            ("terms", &pair.terms, &selection.terms),
            ("privacy", &pair.privacy, &selection.privacy),
        ]
        .into_iter()
        .map(|(kind, entry, output)| {
            let output = output.as_ref();
            LegalBinding {
                source: pair.source.clone(),
                entry: entry.entry.clone(),
                source_content: entry.source_content.clone(),
                id: output.and_then(|page| page.id.clone()).unwrap_or_else(|| {
                    format!("content:{site}-{kind}")
                        .parse()
                        .expect("derived legal identity is namespaced")
                }),
                route: output
                    .and_then(|page| page.route.clone())
                    .unwrap_or_else(|| {
                        format!("/{kind}/")
                            .parse()
                            .expect("conventional legal route is valid")
                    }),
                aliases: output.map_or_else(Vec::new, |page| page.aliases.clone()),
                family: LegalFamily::Utility,
            }
        })
        .collect();
        let route = &publication.legal[0].route;
        let terms = publication
            .machine
            .terms
            .get_or_insert(super::TermsConfiguration {
                path: None,
                tdm_reservation: false,
            });
        if terms
            .path
            .as_deref()
            .is_some_and(|configured| configured.parse::<RoutePath>().as_ref().ok() != Some(route))
        {
            report(
                errors,
                "workspace_legal_pair_conflict",
                &format!("{field}.terms.route"),
                Some(&publication.site),
            );
        } else {
            terms.path = Some(route.as_str().to_owned());
        }
    }
}

pub(super) fn validate(
    brands: &BTreeMap<Key, Brand>,
    sources: &BTreeMap<Key, Source>,
    errors: &mut Vec<Diagnostic>,
) {
    let mut output_ids = BTreeSet::new();
    for publication in brands.values().flat_map(|brand| &brand.publications) {
        let field = format!("brands.publications[{:?}].legal", publication.site.as_str());
        let mut bindings = BTreeSet::new();
        for binding in &publication.legal {
            if !sources.contains_key(&binding.source) {
                report(
                    errors,
                    "workspace_reference",
                    &format!("{field}.source"),
                    Some(&binding.source),
                );
            }
            if !output_ids.insert(&binding.id) {
                report(
                    errors,
                    "workspace_duplicate",
                    &format!("{field}.id"),
                    Some(&binding.id),
                );
            }
            // Across sites this is deliberate reuse. Within one publication a
            // second selection of the same exact source entry is not another body.
            if !bindings.insert((&binding.source, &binding.entry)) {
                report(
                    errors,
                    "workspace_legal_binding_duplicate",
                    &format!("{field}.entry"),
                    Some(&binding.id),
                );
            }
        }
    }
}
