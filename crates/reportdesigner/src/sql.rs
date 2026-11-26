/// Rewrite `@Name` tokens in a SQL text to `?`, skipping quoted strings, `"identifiers"`, `` `identifiers` ``,
/// `[identifiers]`, `--` and `/* */` comments and `@@globals`. Returns the new text and the parameter names in order
/// (a name used twice appears twice). Use it with any database crate that takes positional parameters.
pub fn bind_named(text: &str) -> (String, Vec<String>) {
    let b: Vec<char> = text.chars().collect();
    let n = b.len();
    let is_start = |c: char| c.is_ascii_alphabetic() || c == '_';
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let mut out = String::with_capacity(text.len());
    let mut names = Vec::new();
    let mut i = 0;
    while i < n {
        let c = b[i];
        if c == '\'' || c == '"' || c == '`' {
            let mut j = i + 1;
            while j < n {
                if b[j] == c {
                    if j + 1 < n && b[j + 1] == c { j += 2; continue; }
                    break;
                }
                j += 1;
            }
            let e = (j + 1).min(n);
            out.extend(&b[i..e]);
            i = e;
        } else if c == '[' {
            let e = b[i..].iter().position(|&x| x == ']').map_or(n, |p| i + p + 1);
            out.extend(&b[i..e]);
            i = e;
        } else if c == '-' && i + 1 < n && b[i + 1] == '-' {
            let e = b[i..].iter().position(|&x| x == '\n').map_or(n, |p| i + p);
            out.extend(&b[i..e]);
            i = e;
        } else if c == '/' && i + 1 < n && b[i + 1] == '*' {
            let e = (i + 2..n.saturating_sub(1)).find(|&k| b[k] == '*' && b[k + 1] == '/').map_or(n, |k| k + 2);
            out.extend(&b[i..e]);
            i = e;
        } else if c == '@' && i + 1 < n && is_start(b[i + 1]) && !(i > 0 && (b[i - 1] == '@' || is_word(b[i - 1]))) {
            let mut j = i + 1;
            while j < n && is_word(b[j]) { j += 1; }
            names.push(b[i + 1..j].iter().collect());
            out.push('?');
            i = j;
        } else {
            out.push(c);
            i += 1;
        }
    }
    (out, names)
}
