// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
use onenote_parser::{
    Parser,
    contents::{Content, EmbeddedObject, Image, Ink, OutlineElement, OutlineItem, RichText},
    page::PageContent,
};
use serde_json::json;
use std::{
    env,
    fmt::Write,
    fs::File,
    io::{self, BufRead, BufReader, Read, Seek},
};
use typed_path::TypedPath;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const LIMIT: u64 = 256 << 20;

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

// OneNote indexes formatting and visible hyperlink labels in UTF-16 units.
// Walk each scalar once, including surrogate pairs, without splitting UTF-8.
fn rich_text(out: &mut String, t: &RichText) -> Result<()> {
    let links = t.hyperlinks();
    let mut chars = t.text().char_indices().peekable();
    let (mut offset, mut run, mut link) = (0u32, 0usize, 0usize);
    let mut anchor = None;
    while let Some(&(start, _)) = chars.peek() {
        while t.text_run_indices().get(run).is_some_and(|&i| i <= offset) {
            run += 1
        }
        while links.get(link).is_some_and(|l| l.end() <= offset) {
            link += 1
        }
        let style = t
            .text_run_formatting()
            .get(run)
            .unwrap_or(t.paragraph_style());
        let mut end = t.text_run_indices().get(run).copied().unwrap_or(u32::MAX);
        let mut target = None;
        if let Some(l) = links.get(link) {
            if l.start() > offset {
                end = end.min(l.start())
            } else {
                end = end.min(l.end());
                let url = l.target().trim();
                if url.split_once(':').is_some_and(|(scheme, _)| {
                    matches!(
                        scheme.to_ascii_lowercase().as_str(),
                        "http" | "https" | "onenote" | "mailto"
                    )
                }) {
                    target = Some(url)
                }
            }
        }
        while offset < end {
            let Some((_, ch)) = chars.next() else { break };
            offset += ch.len_utf16() as u32;
        }
        let stop = chars.peek().map_or(t.text().len(), |(pos, _)| *pos);
        if style.hidden() && style.hyperlink() {
            continue;
        }
        if anchor != target {
            if anchor.is_some() {
                out.push_str("</a>")
            }
            if let Some(url) = target {
                write!(out, "<a href=\"{}\">", escape(url))?
            }
            anchor = target;
        }
        let tags = [
            (style.bold(), "strong"),
            (style.italic(), "em"),
            (style.strikethrough(), "del"),
            (style.underline(), "u"),
            (style.superscript(), "sup"),
            (style.subscript(), "sub"),
        ];
        for (enabled, tag) in tags {
            if enabled {
                write!(out, "<{tag}>")?
            }
        }
        out.push_str(&escape(&t.text()[start..stop]).replace('\n', "<br>"));
        for (enabled, tag) in tags.into_iter().rev() {
            if enabled {
                write!(out, "</{tag}>")?
            }
        }
    }
    if anchor.is_some() {
        out.push_str("</a>")
    }
    Ok(())
}

#[derive(Default)]
struct Export {
    ink_paths: String,
    bounds: Option<(f32, f32, f32, f32)>,
    html: String,
    assets: usize,
    pages: usize,
    bytes: u64,
}

impl Export {
    // Only generated, numbered files are written to the private working directory.
    fn asset(&mut self, reader: impl Read, label: &str, ext: &str, image: bool) -> Result<()> {
        self.assets += 1;
        if self.assets > 50000 {
            return Err("attachment limit exceeded".into());
        }
        let mut file = File::create_new(self.assets.to_string())?;
        let n = io::copy(&mut reader.take(LIMIT + 1), &mut file)?;
        self.bytes += n;
        if n > LIMIT || self.bytes > 1 << 30 {
            return Err("attachment size limit exceeded".into());
        }
        let ext = ext.trim_start_matches('.').to_ascii_lowercase();
        let ext = match ext.as_str() {
            "jpg" | "jpeg" | "png" | "gif" | "bmp" | "webp" | "pdf" | "docx" | "xlsx" | "pptx"
            | "mp3" | "wav" | "m4a" | "mp4" | "txt" | "zip" => ext.as_str(),
            "ink-svg" if image => "svg",
            _ => "bin",
        };
        let path = format!("media/one-{}.{ext}", self.assets);
        println!("{}", json!({"asset":path,"size":n}));
        let label = escape(label);
        if image && ext != "bin" {
            write!(self.html, "<p><img src=\"{path}\" alt=\"{label}\"></p>")?
        } else {
            write!(self.html, "<p><a href=\"{path}\">{label}</a></p>")?
        }
        Ok(())
    }
    fn image(&mut self, img: &Image) -> Result<()> {
        if let Some(reader) = img.read() {
            let mut reader = BufReader::new(reader);
            let ext = match reader.fill_buf()? {
                [0xff, 0xd8, 0xff, ..] => "jpg",
                [0x89, b'P', b'N', b'G', ..] => "png",
                [b'G', b'I', b'F', ..] => "gif",
                _ => match img.extension().unwrap_or("").trim_start_matches('.') {
                    "bmp" => "bmp",
                    "webp" => "webp",
                    _ => "bin",
                },
            };
            self.asset(
                reader,
                img.alt_text().or(img.image_filename()).unwrap_or("Image"),
                ext,
                true,
            )?;
        } else {
            self.html.push_str("<p>[Image not embedded in source]</p>")
        }
        if let Some(text) = img.text() {
            write!(self.html, "<p>{}</p>", escape(text))?
        }
        Ok(())
    }
    fn ink(&mut self, ink: &Ink) -> Result<()> {
        // OneNote can store each letter as a separate ink group in page coordinates.
        let paths = &mut self.ink_paths;
        let (mut x, mut y, mut right, mut bottom) =
            self.bounds
                .unwrap_or((f32::MAX, f32::MAX, f32::MIN, f32::MIN));
        let mut groups = vec![ink];
        while let Some(group) = groups.pop() {
            groups.extend(group.child_groups().iter().rev());
            for stroke in group.ink_strokes() {
                let w = stroke.width().clamp(0.5, 256.);
                let color = stroke.color().unwrap_or(0) & 0xffffff;
                let opacity = 1. - f32::from(stroke.transparency().unwrap_or(0)) / 255.;
                write!(
                    paths,
                    "<polyline stroke=\"#{color:06x}\" stroke-opacity=\"{opacity}\" stroke-width=\"{w}\" points=\""
                )?;
                let points = stroke.absolute_path();
                for p in points
                    .iter()
                    .chain(points.first().filter(|_| points.len() == 1))
                {
                    let (a, b) = (p.x(), p.y());
                    if !a.is_finite() || !b.is_finite() || !w.is_finite() {
                        return Err("invalid ink geometry".into());
                    }
                    x = x.min(a - w);
                    y = y.min(b - w);
                    right = right.max(a + w);
                    bottom = bottom.max(b + w);
                    write!(paths, "{a:.3},{b:.3} ")?;
                    if paths.len() > 32 << 20 {
                        return Err("ink exceeds limit".into());
                    }
                }
                paths.push_str("\"/>");
            }
        }
        if right > x && bottom > y {
            self.bounds = Some((x, y, right, bottom));
        }
        Ok(())
    }
    fn finish_ink(&mut self) -> Result<()> {
        let paths = std::mem::take(&mut self.ink_paths);
        if let Some((x, y, right, bottom)) = self.bounds.take() {
            let svg = format!(
                "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"{x} {y} {} {}\" fill=\"none\" stroke-linecap=\"round\" stroke-linejoin=\"round\">{paths}</svg>",
                right - x,
                bottom - y
            );
            self.asset(svg.as_bytes(), "Handwriting", "ink-svg", true)?;
        }
        Ok(())
    }
    fn items(&mut self, items: &[OutlineItem], depth: usize) -> Result<()> {
        if depth > 96 {
            return Err("outline nesting limit exceeded".into());
        }
        for item in items {
            match item {
                OutlineItem::Group(g) => self.items(g.outlines(), depth + 1)?,
                OutlineItem::Element(e) => self.element(e, depth + 1)?,
            }
        }
        Ok(())
    }
    fn element(&mut self, e: &OutlineElement, depth: usize) -> Result<()> {
        if depth > 96 {
            return Err("table nesting limit exceeded".into());
        }
        for c in e.contents() {
            match c {
                Content::RichText(t) => {
                    self.html.push_str("<p>");
                    if let Some(tag) = t.note_tags().iter().find(|t| t.item_status().task_tag()) {
                        self.html.push_str(if tag.item_status().completed() {
                            "<input type=\"checkbox\" checked>"
                        } else {
                            "<input type=\"checkbox\">"
                        });
                    } else if !e.list_contents().is_empty() {
                        self.html.push_str("- ")
                    }
                    rich_text(&mut self.html, t)?;
                    self.html.push_str("</p>");
                    for obj in t.embedded_objects() {
                        if let EmbeddedObject::Ink(i) = obj {
                            self.ink(i.ink())?
                        }
                    }
                }
                Content::Table(table) => {
                    self.html.push_str("<table>");
                    for row in table.contents() {
                        self.html.push_str("<tr>");
                        for cell in row.contents() {
                            self.html.push_str("<td>");
                            for child in cell.contents() {
                                self.element(child, depth + 1)?
                            }
                            self.html.push_str("</td>");
                        }
                        self.html.push_str("</tr>");
                    }
                    self.html.push_str("</table>");
                }
                Content::Image(i) => self.image(i)?,
                Content::EmbeddedFile(f) => self.asset(
                    f.read(),
                    f.filename(),
                    f.filename().rsplit('.').next().unwrap_or(""),
                    false,
                )?,
                Content::Ink(i) => self.ink(i)?,
                Content::Unknown => self.html.push_str("<p>[Unsupported outline content]</p>"),
            }
            if self.html.len() > 32 << 20 {
                return Err("page exceeds limit".into());
            }
        }
        self.items(e.children(), depth)
    }
    fn section(&mut self, data: &[u8], name: &str) -> Result<()> {
        let section = Parser::new().parse_section_buffer(data, TypedPath::derive(name))?;
        if !section.report().warnings().is_empty() {
            println!("{}", json!({"warnings":section.report().warnings().len()}));
        }
        for series in section.page_series() {
            for page in series.pages() {
                self.pages += 1;
                if self.pages > 10000 {
                    return Err("page limit exceeded".into());
                }
                self.html.clear();
                let mut regions = Vec::new();
                for block in page.contents() {
                    let start = self.html.len();
                    match block {
                        PageContent::Outline(o) => self.items(o.items(), 0)?,
                        PageContent::Image(i) => self.image(i)?,
                        PageContent::EmbeddedFile(f) => self.asset(
                            f.read(),
                            f.filename(),
                            f.filename().rsplit('.').next().unwrap_or(""),
                            false,
                        )?,
                        PageContent::Ink(i) => self.ink(i)?,
                        PageContent::Unknown => {
                            self.html.push_str("<p>[Unsupported page content]</p>")
                        }
                    }
                    let (x, y, width, height) = match block {
                        PageContent::Outline(o) => (
                            o.offset_horizontal(),
                            o.offset_vertical(),
                            o.layout_max_width(),
                            o.layout_max_height(),
                        ),
                        PageContent::Image(i) => (
                            i.offset_horizontal(),
                            i.offset_vertical(),
                            i.layout_max_width(),
                            i.layout_max_height(),
                        ),
                        PageContent::EmbeddedFile(f) => (
                            f.offset_horizontal(),
                            f.offset_vertical(),
                            f.layout_max_width(),
                            f.layout_max_height(),
                        ),
                        _ => continue,
                    };
                    if let (Some(x), Some(y)) = (x, y)
                        && start < self.html.len()
                    {
                        regions.push(json!({"x":x*48.,"y":y*48.,"width":width.map(|w|w*48.),"height":height.map(|h|h*48.),"start":start,"end":self.html.len()}));
                    }
                }
                let ink_start = self.html.len();
                let bounds = self.bounds;
                self.finish_ink()?;
                if let Some((x, y, right, bottom)) = bounds {
                    // Ink space uses hundredths of a millimetre.
                    let scale = 96. / 2540.;
                    regions.push(json!({"x":x*scale,"y":y*scale,"width":(right-x)*scale,"height":(bottom-y)*scale,"start":ink_start,"end":self.html.len(),"ink":true}));
                }
                if let Some(rec) = page.ink_recognition() {
                    write!(self.html, "<p>{}</p>", escape(&rec.text()))?
                }
                self.bytes += self.html.len() as u64;
                if self.html.len() > 32 << 20 || self.bytes > 1 << 30 {
                    return Err("page size limit exceeded".into());
                }
                println!(
                    "{}",
                    json!({"section":name,"pageID":page.link_target_id(),"title":page.title_text().unwrap_or(""),"level":page.level(),"html":self.html,"regions":regions,"author":page.author(),"created":page.created_time().unix_timestamp(),"updated":page.updated_time().unix_timestamp()})
                );
            }
        }
        Ok(())
    }
}

fn run() -> Result<()> {
    let mut file = File::open(env::args_os().nth(1).ok_or("missing file")?)?;
    let mut export = Export::default();
    let mut signature = [0; 4];
    file.read_exact(&mut signature)?;
    file.rewind()?;
    if &signature == b"MSCF" {
        let mut cabinet = cab::Cabinet::new(file)?;
        let mut total = 0u64;
        let mut sections = Vec::new();
        for entry in cabinet.folder_entries().flat_map(|f| f.file_entries()) {
            total += u64::from(entry.uncompressed_size());
            if total > 1 << 30 {
                return Err("package exceeds expanded limit".into());
            }
            let name = entry.name();
            if name.to_ascii_lowercase().ends_with(".one")
                && !name
                    .split(['/', '\\'])
                    .any(|part| part.eq_ignore_ascii_case("OneNote_RecycleBin"))
            {
                sections.push(name.to_owned());
            }
        }
        for name in sections {
            let mut bytes = Vec::new();
            cabinet
                .read_file(&name)?
                .take(LIMIT + 1)
                .read_to_end(&mut bytes)?;
            if bytes.len() as u64 > LIMIT {
                return Err("section exceeds limit".into());
            }
            export.section(&bytes, &name)?;
        }
    } else {
        let mut bytes = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > LIMIT {
            return Err("section exceeds limit".into());
        }
        let source = env::args_os().nth(1).unwrap();
        let name = std::path::Path::new(&source)
            .file_name()
            .ok_or("missing section name")?;
        export.section(&bytes, &name.to_string_lossy())?;
    }
    if export.pages == 0 {
        return Err("no readable pages".into());
    }
    Ok(())
}

fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1)
    }
}
