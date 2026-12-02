// Keep this boundary check aligned with Lean 4.36's Init.Meta.Defs and
// the hierarchy's lean-module-name.mjs adapter.
fn identifier_start(character: char) -> bool {
    character.is_ascii_alphabetic()
        || character == '_'
        || matches!(character as u32,
        0x00c0..=0x00d6 | 0x00d8..=0x00f6 | 0x00f8..=0x017f |
        0x0391..=0x039f | 0x03a1..=0x03a2 | 0x03a4..=0x03a9 |
        0x03b1..=0x03ba | 0x03bc..=0x03fb | 0x1f00..=0x1ffe |
        0x2100..=0x214f | 0x1d49c..=0x1d59f)
}

fn identifier_rest(character: char) -> bool {
    identifier_start(character)
        || character.is_ascii_digit()
        || matches!(character, '\'' | '!' | '?')
        || matches!(character as u32, 0x2080..=0x2089 | 0x2090..=0x209c | 0x1d62..=0x1d6a | 0x2c7c)
}

pub fn valid_lean_module_name(name: &str) -> bool {
    if name.len() > 4096
        || name.chars().any(char::is_control)
        || name
            .strip_prefix("«external:")
            .and_then(|component| component.split_once('»'))
            .is_some_and(|(_, tail)| tail.is_empty())
    {
        return false;
    }
    let mut characters = name.chars().peekable();
    loop {
        let Some(first) = characters.next() else {
            return false;
        };
        if first == '«' {
            if !characters.any(|character| character == '»') {
                return false;
            }
        } else {
            if !identifier_start(first) {
                return false;
            }
            while characters
                .next_if(|&character| identifier_rest(character))
                .is_some()
            {}
        }
        match characters.next() {
            None => return true,
            Some('.') => {}
            _ => return false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_names_before_copying_them() {
        for name in [
            "Mathlib.Data.Set",
            "Énergie.α₂",
            "𝒜.Greek?",
            "Foo.«some.name with spaces»",
            "«x«y».Z",
        ] {
            assert!(valid_lean_module_name(name), "{name}");
        }
        for name in [
            "Foo..Bar",
            "not a module name",
            "Foo.",
            ".Bar",
            "Foo.0",
            "Foo.«unterminated",
            "Foo.«a»b",
            "\nFoo",
            "λ.X",
            "«external:file:///tmp/A.lean»",
        ] {
            assert!(!valid_lean_module_name(name), "{name}");
        }
    }
}
