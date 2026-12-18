// Plain-text table with width computed in characters (Cyrillic-safe, no ANSI).

/// Renders `headers` + `rows` as left-aligned columns separated by two spaces. Cells are cut at 60 chars.
pub fn render_table(headers: &[&str], rows: &[Vec<String>]) -> String {
    let cols = headers.len();
    let clip = |s: &str| -> String {
        let one_line = s.replace(['\n', '\r'], " ");
        if one_line.chars().count() > 60 {
            let cut: String = one_line.chars().take(59).collect();
            format!("{cut}…")
        } else {
            one_line
        }
    };
    let rows: Vec<Vec<String>> = rows.iter().map(|r| (0..cols).map(|i| clip(r.get(i).map_or("", |s| s.as_str()))).collect()).collect();
    let mut widths: Vec<usize> = headers.iter().map(|h| h.chars().count()).collect();
    for r in &rows {
        for (i, c) in r.iter().enumerate() {
            widths[i] = widths[i].max(c.chars().count());
        }
    }
    let line = |cells: Vec<&str>| -> String {
        let mut out = String::new();
        for (i, c) in cells.iter().enumerate() {
            out.push_str(c);
            if i + 1 < cols {
                let pad = widths[i].saturating_sub(c.chars().count());
                out.extend(std::iter::repeat_n(' ', pad + 2));
            }
        }
        out
    };
    let mut lines = vec![line(headers.to_vec())];
    for r in &rows {
        lines.push(line(r.iter().map(|s| s.as_str()).collect()));
    }
    lines.join("\n")
}
