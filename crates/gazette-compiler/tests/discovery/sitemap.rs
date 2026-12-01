//! Partitioned discovery exercises the existing resolved corpus and native XML writer.

use super::*;
use gazette_core::source::{CapturedSource, Limits as OutputLimits};

fn configured(count: usize) -> String {
    configuration().replace(
        "site='site:home'\npublic_base_url",
        &format!("site='site:home'\nmachine={{sitemap=true,sitemap_urls_per_file={count}}}\npublic_base_url"),
    )
}

fn bytes<'a>(tree: &'a CapturedSource, path: &str) -> &'a [u8] {
    tree.file(&path.parse().expect("output path"))
        .expect("complete output")
}

#[test]
fn partition_setting_is_bounded_site_owned_and_requires_sitemap_selection() {
    for count in [1, 50_000] {
        let compiled = workspace::compile(&configured(count), Default::default()).unwrap();
        assert_eq!(
            compiled
                .workspace
                .publication_for(&key("site:home"))
                .unwrap()
                .machine
                .sitemap_urls_per_file,
            Some(count)
        );
        assert_eq!(
            compiled
                .workspace
                .publication_for(&key("site:foreign"))
                .unwrap()
                .machine
                .sitemap_urls_per_file,
            None
        );
    }
    for invalid in [
        configured(0),
        configured(50_001),
        configured(1).replace("sitemap=true", "sitemap=false"),
        configured(1).replace("sitemap=true,", ""),
        configured(1).replace("sitemap_urls_per_file=1", "sitemap_urls_per_file=-1"),
        configured(1).replace("sitemap_urls_per_file=1", "sitemap_urls_per_file='1'"),
        configured(1).replace(
            "sitemap_urls_per_file=1",
            "sitemap_urls_per_file=1,sitemap_urls_per_file=2",
        ),
    ] {
        assert!(
            workspace::compile(&invalid, Default::default()).is_err(),
            "reject {invalid}"
        );
    }
}

#[test]
fn small_sets_preserve_exact_single_file_and_partitioned_union_is_the_same_selection() {
    with_pages(&configured(2), &files(), |pages, _| {
        let tree = pages
            .sitemaps(OutputLimits::default())
            .expect("single sitemap");
        assert_eq!(tree.inventory().entries().len(), 1);
        assert_eq!(bytes(&tree, "sitemap.xml"), pages.sitemap(1 << 20).unwrap());
    });
    with_pages(&configured(1), &files(), |pages, _| {
        let tree = pages
            .sitemaps(OutputLimits::default())
            .expect("partitioned set");
        assert_eq!(tree.inventory().entries().len(), 3);
        assert_eq!(
            xml_values(bytes(&tree, "sitemap.xml")),
            [
                "https://home.test/mount/sitemap-00001.xml",
                "https://home.test/mount/sitemap-00002.xml",
            ]
        );
        assert!(
            std::str::from_utf8(bytes(&tree, "sitemap.xml"))
                .unwrap()
                .contains("<sitemapindex xmlns=")
        );
        let all: Vec<_> = ["sitemap-00001.xml", "sitemap-00002.xml"]
            .into_iter()
            .flat_map(|path| xml_values(bytes(&tree, path)))
            .collect();
        assert_eq!(
            all,
            pages
                .pages()
                .map(|page| page.route.canonical_url.clone())
                .collect::<Vec<_>>()
        );
        for entry in tree.inventory().entries() {
            let value = std::str::from_utf8(tree.file(&entry.path).unwrap()).unwrap();
            for absent in ["lastmod", "foreign.test", "retired", "Private body"] {
                assert!(!value.contains(absent));
            }
        }
        let repeated = pages.sitemaps(OutputLimits::default()).unwrap();
        assert_eq!(tree.inventory(), repeated.inventory());
    });
}

fn url_dates(bytes: &[u8]) -> std::collections::BTreeMap<String, Option<String>> {
    use quick_xml::{Reader, events::Event};

    let mut xml = Reader::from_reader(bytes);
    let mut urls = std::collections::BTreeMap::new();
    let (mut url, mut date) = (None, None);
    loop {
        match xml.read_event().expect("strict sitemap XML") {
            Event::Start(element) if element.name().as_ref() == b"loc" => {
                url = Some(
                    xml.read_text(element.name())
                        .unwrap()
                        .decode()
                        .unwrap()
                        .into_owned(),
                );
            }
            Event::Start(element) if element.name().as_ref() == b"lastmod" => {
                date = Some(
                    xml.read_text(element.name())
                        .unwrap()
                        .decode()
                        .unwrap()
                        .into_owned(),
                );
            }
            Event::End(element) if element.name().as_ref() == b"url" => {
                assert!(urls.insert(url.take().unwrap(), date.take()).is_none());
            }
            Event::Eof => return urls,
            _ => {}
        }
    }
}

#[test]
fn authored_dates_follow_nested_members_and_only_url_entries() {
    let config = format!(
        "[[taxonomies]]\nid='taxonomy:topics'\nlabel='Topics'\n{}",
        configured(1).replace(
            "public_base_url='https://home.test/mount/'",
            "public_base_url='https://home.test/mount/'\n\
             taxonomy_pages=[{taxonomy='taxonomy:topics',route='/topics/',template='taxonomy.html'}]"
        )
    );
    let original = "2026-11-24T16:21:12.2+00:00";
    let mut source = files();
    for (name, route, kind, modified) in [
        (
            "collection:root",
            "root",
            "{kind='collection'}",
            Some("2026-11-23"),
        ),
        (
            "collection:child",
            "child",
            "{kind='collection',parent='collection:root'}",
            None,
        ),
        ("collection:empty", "empty", "{kind='collection'}", None),
        (
            "collection:more-recent",
            "more-recent",
            "{kind='collection'}",
            Some("2026-11-27"),
        ),
        (
            "journey:one",
            "journey",
            "{kind='journey',collection='collection:child',members=[{content='article:dated',primary=true}]}",
            // A different authored calendar day, but an older instant than the article.
            Some("2026-11-25T01:20:00+11:00"),
        ),
        (
            "article:dated",
            "dated",
            "{kind='page',family={kind='article'}}",
            Some(original),
        ),
    ] {
        let page = document(
            name,
            "home",
            route,
            "published",
            &format!("/{route}/"),
            kind,
        );
        let page = match modified {
            Some(date) => page.replacen("route=", &format!("modified='{date}'\nroute="), 1),
            None => page,
        };
        source.push((format!("home/{route}.md"), page));
    }
    let compiled = workspace::compile(&config, Default::default()).unwrap();
    let corpus = ParsedCorpus::parse(
        source.iter().map(|(path, text)| Input {
            path: path.parse().unwrap(),
            bytes: text.as_bytes(),
        }),
        Default::default(),
        &gazette_adapter_markdown::Comrak,
    )
    .unwrap();
    let resolved = authored::resolve(&compiled, &corpus, Limits::default()).unwrap();
    let site = key("site:home");
    let discovery = resolved.discovery().unwrap();
    let taxonomies = resolved.project_taxonomy_pages(&site, &discovery).unwrap();
    let pages = resolved
        .project_site_pages(&site)
        .unwrap()
        .with_taxonomy_pages(&taxonomies)
        .unwrap();
    let expected: std::collections::BTreeMap<_, _> = [
        ("a", None),
        ("child", Some(original)),
        ("dated", Some(original)),
        ("empty", None),
        ("journey", Some(original)),
        ("more-recent", Some("2026-11-27")),
        ("root", Some(original)),
        ("topics", None),
        ("z", None),
    ]
    .into_iter()
    .map(|(slug, date)| {
        (
            format!("https://home.test/mount/{slug}/"),
            date.map(str::to_owned),
        )
    })
    .collect();
    assert_eq!(url_dates(&pages.sitemap(1 << 20).unwrap()), expected);
    let tree = pages.sitemaps(OutputLimits::default()).unwrap();
    assert_eq!(tree.inventory().entries().len(), expected.len() + 1);
    assert!(!String::from_utf8_lossy(bytes(&tree, "sitemap.xml")).contains("lastmod"));
    let partitioned = (1..=expected.len())
        .flat_map(|ordinal| {
            let entries = url_dates(bytes(&tree, &format!("sitemap-{ordinal:05}.xml")));
            assert_eq!(entries.len(), 1);
            entries
        })
        .collect::<std::collections::BTreeMap<_, _>>();
    assert_eq!(partitioned, expected);
}

#[test]
fn byte_partitioning_measures_escaped_entries_without_using_aggregate_as_a_threshold() {
    let mut source = files();
    for (_, text) in &mut source {
        *text = text
            .replace("path='/a/'", &format!("path='/a{}/'", "x".repeat(600)))
            .replace("path='/z/'", &format!("path='/z{}/'", "x".repeat(600)))
            .replacen("route=", "modified='2026-11-24T16:21:12.2Z'\nroute=", 1);
    }
    let mut single_file_ceiling = 0;
    with_pages(&configured(1), &source, |pages, _| {
        let tree = pages.sitemaps(OutputLimits::default()).unwrap();
        single_file_ceiling = bytes(&tree, "sitemap-00001.xml").len() as u64;
    });
    with_pages(&configured(50_000), &source, |pages, _| {
        let tree = pages
            .sitemaps(OutputLimits {
                file_bytes: single_file_ceiling,
                ..OutputLimits::default()
            })
            .expect("split by exact XML bytes");
        assert_eq!(tree.inventory().entries().len(), 3);
        for entry in tree.inventory().entries() {
            assert!(tree.file(&entry.path).unwrap().len() as u64 <= single_file_ceiling);
        }
        let expected = tree.inventory().total_bytes();
        let exact = OutputLimits {
            entries: 3,
            file_bytes: single_file_ceiling,
            total_bytes: expected,
            ..OutputLimits::default()
        };
        assert_eq!(tree.inventory(), pages.sitemaps(exact).unwrap().inventory());
        let failed = pages
            .sitemaps(OutputLimits {
                total_bytes: expected - 1,
                ..exact
            })
            .unwrap_err();
        assert_eq!(failed.code(), "source_limit");
        assert_eq!(
            pages
                .sitemaps(OutputLimits {
                    file_bytes: single_file_ceiling - 1,
                    ..exact
                })
                .unwrap_err()
                .code(),
            "discovery_limit"
        );
    });
}

#[test]
fn index_and_inventory_bounds_reject_whole_set_without_truncation() {
    with_pages(&configured(1), &files(), |pages, _| {
        let tree = pages.sitemaps(OutputLimits::default()).unwrap();
        let index_length = bytes(&tree, "sitemap.xml").len() as u64;
        assert!(index_length > bytes(&tree, "sitemap-00001.xml").len() as u64);
        assert_eq!(
            pages
                .sitemaps(OutputLimits {
                    file_bytes: index_length - 1,
                    ..OutputLimits::default()
                })
                .unwrap_err()
                .code(),
            "discovery_limit"
        );
        assert!(
            pages
                .sitemaps(OutputLimits {
                    entries: 2,
                    ..OutputLimits::default()
                })
                .is_err()
        );
        assert!(
            pages
                .sitemaps(OutputLimits {
                    depth: 0,
                    ..OutputLimits::default()
                })
                .is_err()
        );
        let mut reversed = files();
        reversed.reverse();
        with_pages(&configured(1), &reversed, |other, _| {
            assert_eq!(
                tree.inventory(),
                other.sitemaps(OutputLimits::default()).unwrap().inventory()
            );
        });
    });
}
