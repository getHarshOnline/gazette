//! Complete deterministic sitemap packaging over the already selected canonical records.

use super::{SitePages, SitePagesError, bounded};
use gazette_core::{
    publication::{
        Key,
        content::{ContentKind, ContentNode, EditorialDate},
        routing::RoutePath,
    },
    source::{CapturedSource, Content, EntryPath, InventoryBuilder, Limits, Sha256Digest},
};
use quick_xml::{
    Writer,
    events::{BytesDecl, BytesEnd, BytesStart, BytesText, Event},
};
use std::{
    cmp::Ordering,
    collections::BTreeMap,
    io::{self, Write},
    ops::Range,
};

const URLS: usize = 50_000;
const BYTES: usize = 52_428_800;

#[derive(Clone, Copy)]
struct SitemapUrl<'a> {
    url: &'a str,
    modified: Option<&'a EditorialDate>,
}

pub(super) fn single(pages: &SitePages<'_>, maximum: usize) -> Result<Vec<u8>, SitePagesError> {
    let urls = urls(pages)?;
    if urls.len() > URLS {
        return Err(SitePagesError::Limit("sitemap URLs"));
    }
    for url in &urls {
        check_url(url.url)?;
    }
    document("urlset", "url", urls.into_iter(), maximum.min(BYTES))
}

pub(super) fn assemble(
    pages: &SitePages<'_>,
    limits: Limits,
) -> Result<CapturedSource, SitePagesError> {
    let count = pages
        .publication
        .machine
        .sitemap_urls_per_file
        .unwrap_or(URLS);
    if !(1..=URLS).contains(&count) {
        return Err(SitePagesError::Limit("sitemap URLs per file"));
    }
    let maximum = usize::try_from(limits.file_bytes)
        .unwrap_or(usize::MAX)
        .min(BYTES);
    let urls = urls(pages)?;
    let ranges = partition(&urls, count, maximum, limits.entries)?;
    let mut builder = InventoryBuilder::new(limits);
    let mut files = BTreeMap::new();
    let root: EntryPath = "sitemap.xml".parse().map_err(SitePagesError::Output)?;
    if ranges.len() == 1 {
        let bytes = emission(
            &builder,
            &root,
            "urlset",
            "url",
            urls[ranges[0].clone()].iter().copied(),
            maximum,
        )?;
        insert(&mut builder, &mut files, root, bytes)?;
    } else {
        let base = pages
            .owner
            .base_url(&pages.publication.site)
            .ok_or(SitePagesError::BrandRequired)?;
        let paths = (1..=ranges.len())
            .map(|ordinal| {
                let route: RoutePath = format!("/sitemap-{ordinal:05}.xml")
                    .parse()
                    .map_err(|_| SitePagesError::Limit("sitemap partition route"))?;
                let url = base.resolve(&route);
                check_url(&url)?;
                Ok((route.output().clone(), url))
            })
            .collect::<Result<Vec<_>, SitePagesError>>()?;
        let index = emission(
            &builder,
            &root,
            "sitemapindex",
            "sitemap",
            paths.iter().map(|(_, url)| SitemapUrl {
                url,
                modified: None,
            }),
            maximum,
        )?;
        insert(&mut builder, &mut files, root, index)?;
        for (range, (path, _)) in ranges.into_iter().zip(paths) {
            let bytes = emission(
                &builder,
                &path,
                "urlset",
                "url",
                urls[range].iter().copied(),
                maximum,
            )?;
            insert(&mut builder, &mut files, path, bytes)?;
        }
    }
    CapturedSource::from_parts(builder.finish(), files).map_err(SitePagesError::Output)
}

fn urls<'a>(pages: &'a SitePages<'_>) -> Result<Vec<SitemapUrl<'a>>, SitePagesError> {
    let dates = container_dates(pages);
    let mut urls: Vec<_> = pages
        .pages
        .iter()
        .filter(|page| {
            page.node
                .route
                .as_ref()
                .is_none_or(|route| route.canonical.is_none())
        })
        .map(|page| {
            let url = page.route.canonical_url.as_str();
            let own = dates
                .get(&page.node.id)
                .copied()
                .flatten()
                .or(page.node.modified.as_ref());
            SitemapUrl {
                url,
                modified: newest(own, pages.listing_pages.get(url)),
            }
        })
        .chain(pages.taxonomies.iter().map(|listing| SitemapUrl {
            url: &listing.url,
            modified: None,
        }))
        .collect();
    urls.sort_unstable_by_key(|entry| entry.url);
    if urls.windows(2).any(|pair| pair[0].url == pair[1].url) {
        return Err(SitePagesError::Collision);
    }
    Ok(urls)
}

// Each structural node is folded once, after its children. Explicit stack frames
// keep deeply nested collections independent of the call stack.
fn container_dates<'a>(pages: &'a SitePages<'_>) -> BTreeMap<&'a Key, Option<&'a EditorialDate>> {
    let graph = pages.owner.graph();
    let mut dates = BTreeMap::new();
    let mut pending: Vec<(&ContentNode, Option<Vec<&ContentNode>>)> = Vec::new();
    for page in &pages.pages {
        if !matches!(
            page.node.structure,
            ContentKind::Collection { .. } | ContentKind::Journey { .. }
        ) {
            continue;
        }
        pending.push((page.node, None));
        while let Some((node, children)) = pending.pop() {
            if dates.contains_key(&node.id) {
                continue;
            }
            let modified = node.modified.as_ref();
            if let Some(children) = children {
                let latest = children
                    .into_iter()
                    .fold(modified, |latest, child| newest(latest, dates[&child.id]));
                dates.insert(&node.id, latest);
            } else {
                let children = graph.editorial_children(&node.id);
                if children.is_empty() {
                    dates.insert(&node.id, modified);
                    continue;
                }
                let continuation = pending.len();
                pending.push((node, None));
                pending.extend(children.iter().map(|child| (*child, None)));
                pending[continuation].1 = Some(children);
            }
        }
    }
    dates
}

pub(super) fn newest<'a>(
    left: Option<&'a EditorialDate>,
    right: Option<&'a EditorialDate>,
) -> Option<&'a EditorialDate> {
    match (left, right) {
        (Some(left), Some(right)) => {
            let order = left.chronological_cmp(right).unwrap_or_else(|| {
                // Compare the UTC day when only one date has a time. Prefer
                // known precision on the same day without assigning a time.
                crate::authored::listings::editorial_day_order(left, right)
                    .then_with(|| left.is_date_only().cmp(&right.is_date_only()).reverse())
            });
            Some(if order == Ordering::Less { right } else { left })
        }
        (left, right) => left.or(right),
    }
}

fn check_url(url: &str) -> Result<(), SitePagesError> {
    if url.chars().count() >= 2048 {
        return Err(SitePagesError::Limit("sitemap URL characters"));
    }
    Ok(())
}

fn partition(
    urls: &[SitemapUrl<'_>],
    count: usize,
    maximum: usize,
    entries: usize,
) -> Result<Vec<Range<usize>>, SitePagesError> {
    // Measure exact framing and each escaped entry with the same writer used for emission.
    let framing = document("urlset", "url", std::iter::empty(), maximum)?.len();
    let mut size = framing;
    let mut start = 0;
    let mut ranges = Vec::new();
    for (index, url) in urls.iter().enumerate() {
        check_url(url.url)?;
        let entry = bounded(maximum, "sitemap entry bytes", |output| {
            location(&mut Writer::new(output), "url", *url)
        })?
        .len();
        if entry > maximum.saturating_sub(framing) {
            return Err(SitePagesError::Limit("sitemap entry bytes"));
        }
        if index - start == count || entry > maximum.saturating_sub(size) {
            ranges.push(start..index);
            if ranges.len() >= URLS || ranges.len() + 2 > entries {
                return Err(SitePagesError::Limit("sitemap file count"));
            }
            start = index;
            size = framing;
        }
        size += entry;
    }
    ranges.push(start..urls.len());
    Ok(ranges)
}

fn emission<'a>(
    builder: &InventoryBuilder,
    path: &EntryPath,
    root: &'static str,
    item: &'static str,
    urls: impl Iterator<Item = SitemapUrl<'a>>,
    maximum: usize,
) -> Result<Vec<u8>, SitePagesError> {
    builder.check_path(path).map_err(SitePagesError::Output)?;
    let remaining = usize::try_from(builder.file_ceiling()).unwrap_or(usize::MAX);
    document(root, item, urls, maximum.min(remaining)).map_err(|error| {
        if remaining < maximum && matches!(error, SitePagesError::Limit(_)) {
            SitePagesError::Output(gazette_core::source::Error::Limit {
                path: path.as_str().into(),
                resource: "file or total bytes",
            })
        } else {
            error
        }
    })
}

fn document<'a>(
    root: &'static str,
    item: &'static str,
    urls: impl Iterator<Item = SitemapUrl<'a>>,
    maximum: usize,
) -> Result<Vec<u8>, SitePagesError> {
    bounded(maximum, "sitemap bytes", |output| {
        let mut xml = Writer::new(output);
        xml.write_event(Event::Decl(BytesDecl::new("1.0", Some("UTF-8"), None)))?;
        let mut element = BytesStart::new(root);
        element.push_attribute(("xmlns", "http://www.sitemaps.org/schemas/sitemap/0.9"));
        xml.write_event(Event::Start(element))?;
        for url in urls {
            location(&mut xml, item, url)?;
        }
        xml.write_event(Event::End(BytesEnd::new(root)))
    })
}

fn location(xml: &mut Writer<impl Write>, item: &str, entry: SitemapUrl<'_>) -> io::Result<()> {
    xml.write_event(Event::Start(BytesStart::new(item)))?;
    xml.write_event(Event::Start(BytesStart::new("loc")))?;
    xml.write_event(Event::Text(BytesText::new(entry.url)))?;
    xml.write_event(Event::End(BytesEnd::new("loc")))?;
    if let Some(modified) = entry.modified {
        xml.write_event(Event::Start(BytesStart::new("lastmod")))?;
        xml.write_event(Event::Text(BytesText::new(modified.authored())))?;
        xml.write_event(Event::End(BytesEnd::new("lastmod")))?;
    }
    xml.write_event(Event::End(BytesEnd::new(item)))
}

fn insert(
    builder: &mut InventoryBuilder,
    files: &mut BTreeMap<EntryPath, Vec<u8>>,
    path: EntryPath,
    bytes: Vec<u8>,
) -> Result<(), SitePagesError> {
    builder
        .insert(
            path.clone(),
            Content::File {
                bytes: bytes.len() as u64,
                sha256: Sha256Digest::of(&bytes),
            },
        )
        .map_err(SitePagesError::Output)?;
    files.insert(path, bytes);
    Ok(())
}
