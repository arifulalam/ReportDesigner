//! `NumberToWords(n, language?, major?, minor?)` — a number spelled out ("en", "en-in" lakh/crore, "bn" Bangla).
//! Mirrors `packages/core/src/numwords.ts`; the conformance vectors keep the two identical.

const ONES: [&str; 20] = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS: [&str; 10] = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const WESTERN: [&str; 5] = ["", "thousand", "million", "billion", "trillion"];
const BN: [&str; 100] = [
    "শূন্য", "এক", "দুই", "তিন", "চার", "পাঁচ", "ছয়", "সাত", "আট", "নয়", "দশ", "এগারো", "বারো", "তেরো", "চৌদ্দ", "পনেরো", "ষোলো", "সতেরো", "আঠারো", "উনিশ",
    "বিশ", "একুশ", "বাইশ", "তেইশ", "চব্বিশ", "পঁচিশ", "ছাব্বিশ", "সাতাশ", "আটাশ", "ঊনত্রিশ",
    "ত্রিশ", "একত্রিশ", "বত্রিশ", "তেত্রিশ", "চৌত্রিশ", "পঁয়ত্রিশ", "ছত্রিশ", "সাঁইত্রিশ", "আটত্রিশ", "ঊনচল্লিশ",
    "চল্লিশ", "একচল্লিশ", "বিয়াল্লিশ", "তেতাল্লিশ", "চুয়াল্লিশ", "পঁয়তাল্লিশ", "ছেচল্লিশ", "সাতচল্লিশ", "আটচল্লিশ", "ঊনপঞ্চাশ",
    "পঞ্চাশ", "একান্ন", "বায়ান্ন", "তিপ্পান্ন", "চুয়ান্ন", "পঞ্চান্ন", "ছাপ্পান্ন", "সাতান্ন", "আটান্ন", "ঊনষাট",
    "ষাট", "একষট্টি", "বাষট্টি", "তেষট্টি", "চৌষট্টি", "পঁয়ষট্টি", "ছেষট্টি", "সাতষট্টি", "আটষট্টি", "ঊনসত্তর",
    "সত্তর", "একাত্তর", "বাহাত্তর", "তিয়াত্তর", "চুয়াত্তর", "পঁচাত্তর", "ছিয়াত্তর", "সাতাত্তর", "আটাত্তর", "ঊনআশি",
    "আশি", "একাশি", "বিরাশি", "তিরাশি", "চুরাশি", "পঁচাশি", "ছিয়াশি", "সাতাশি", "আটাশি", "ঊননব্বই",
    "নব্বই", "একানব্বই", "বিরানব্বই", "তিরানব্বই", "চুরানব্বই", "পঁচানব্বই", "ছিয়ানব্বই", "সাতানব্বই", "আটানব্বই", "নিরানব্বই",
];

#[derive(Clone, Copy, PartialEq)]
enum Lang { En, EnIn, Bn }

fn below100(n: u64, lang: Lang) -> String {
    if lang == Lang::Bn { return BN[n as usize].to_string(); }
    if n < 20 { return ONES[n as usize].to_string(); }
    let mut s = TENS[(n / 10) as usize].to_string();
    let unit = (n % 10) as usize;
    if unit > 0 { s.push('-'); s.push_str(ONES[unit]); }
    s
}

fn below1000(n: u64, lang: Lang) -> String {
    let (h, r) = (n / 100, n % 100);
    let mut parts: Vec<String> = vec![];
    if h > 0 { parts.push(below100(h, lang)); parts.push(if lang == Lang::Bn { "শত" } else { "hundred" }.to_string()); }
    if r > 0 { parts.push(below100(r, lang)); }
    parts.join(" ")
}

fn words(n: u64, lang: Lang) -> String {
    if n == 0 { return if lang == Lang::Bn { BN[0] } else { ONES[0] }.to_string(); }
    let mut parts: Vec<String> = vec![];
    if lang == Lang::En {
        let mut groups: Vec<u64> = vec![];
        let mut m = n;
        while m > 0 { groups.push(m % 1000); m /= 1000; }
        for i in (0..groups.len()).rev() {
            if groups[i] == 0 { continue; }
            parts.push(below1000(groups[i], lang));
            if !WESTERN[i].is_empty() { parts.push(WESTERN[i].to_string()); }
        }
        return parts.join(" ");
    }
    let bn = lang == Lang::Bn;
    let crore = n / 10_000_000;
    let mut rem = n % 10_000_000;
    let lakh = rem / 100_000; rem %= 100_000;
    let thousand = rem / 1000; rem %= 1000;
    if crore > 0 { parts.push(words(crore, lang)); parts.push(if bn { "কোটি" } else { "crore" }.to_string()); }
    if lakh > 0 { parts.push(below100(lakh, lang)); parts.push(if bn { "লাখ" } else { "lakh" }.to_string()); }
    if thousand > 0 { parts.push(below100(thousand, lang)); parts.push(if bn { "হাজার" } else { "thousand" }.to_string()); }
    if rem > 0 { parts.push(below1000(rem, lang)); }
    parts.join(" ")
}

pub fn number_to_words(x: f64, language: Option<&str>, major: Option<&str>, minor: Option<&str>) -> String {
    let l = language.unwrap_or("en").to_lowercase();
    let lang = if l == "bn" || l.starts_with("bn-") { Lang::Bn } else if l == "en-in" { Lang::EnIn } else { Lang::En };
    if !x.is_finite() || x.abs() >= 1e15 { return String::new(); }
    let abs = x.abs();
    let mut int = abs.floor();
    let money = major.is_some();
    let scale = if money { 100.0 } else { 1e6 };
    let mut frac = ((abs - int) * scale + 0.5).floor();
    if frac >= scale { int += 1.0; frac = 0.0; }
    let mut out = words(int as u64, lang);
    if let Some(major) = major {
        out.push(' '); out.push_str(major);
        if frac > 0.0 {
            out.push(' '); out.push_str(if lang == Lang::Bn { "এবং" } else { "and" }); out.push(' ');
            out.push_str(&words(frac as u64, lang));
            if let Some(mi) = minor.filter(|m| !m.is_empty()) { out.push(' '); out.push_str(mi); }
        }
    } else if frac > 0.0 {
        let digits = format!("{:06}", frac as u64);
        let digits = digits.trim_end_matches('0');
        out.push(' '); out.push_str(if lang == Lang::Bn { "দশমিক" } else { "point" });
        for d in digits.chars() {
            out.push(' ');
            let d = d.to_digit(10).unwrap_or(0) as usize;
            out.push_str(if lang == Lang::Bn { BN[d] } else { ONES[d] });
        }
    }
    if x < 0.0 && (int > 0.0 || frac > 0.0) { out = format!("{}{out}", if lang == Lang::Bn { "ঋণাত্মক " } else { "minus " }); }
    out
}
