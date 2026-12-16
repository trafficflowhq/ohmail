//! Keep the main window's physical origin and logical inner size independent of page zoom.
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub struct Screen {
    pub area: Bounds,
    pub scale: f64,
}

const FILE: &str = "main-window";

impl Bounds {
    pub fn save(self, dir: &Path) {
        let Self { x, y, width, height } = self;
        if std::fs::create_dir_all(dir).is_ok() {
            let _ = std::fs::write(dir.join(FILE), format!("{x} {y} {width} {height}\n"));
        }
    }

    pub fn load(dir: &Path) -> Option<Self> {
        let data = std::fs::read_to_string(dir.join(FILE)).ok()?;
        let mut fields = data.split_whitespace();
        let bounds = Self {
            x: fields.next()?.parse().ok()?,
            y: fields.next()?.parse().ok()?,
            width: fields.next()?.parse().ok()?,
            height: fields.next()?.parse().ok()?,
        };
        (fields.next().is_none() && bounds.width > 0 && bounds.height > 0).then_some(bounds)
    }

    pub fn fit(self, screens: &[Screen], minimum: (u32, u32), frame: (u32, u32)) -> Option<Self> {
        // Keep the display containing the title bar, or the closest one if it went away.
        let screen = screens.iter().filter(|s| s.scale.is_finite() && s.scale > 0. && s.area.width > 0 && s.area.height > 0)
            .min_by_key(|s| {
                let distance = |point: i32, start: i32, span: u32| {
                    let offset = i64::from(point) - i64::from(start);
                    offset.abs_diff(offset.clamp(0, i64::from(span) - 1))
                };
                distance(self.x, s.area.x, s.area.width) + distance(self.y, s.area.y, s.area.height)
            })?;
        let area = screen.area;
        let axis = |origin: i32, size: u32, start: i32, span: u32, min: u32, border: u32| {
            let room = span.saturating_sub(border);
            let limit = (f64::from(room) / screen.scale).floor() as u32;
            let logical = size.min(limit).max(min);
            let physical = (f64::from(logical) * screen.scale).round() as u32;
            let end = start.saturating_add_unsigned(room.saturating_sub(physical));
            (origin.clamp(start, end), logical)
        };
        let (x, width) = axis(self.x, self.width, area.x, area.width, minimum.0, frame.0);
        let (y, height) = axis(self.y, self.height, area.y, area.height, minimum.1, frame.1);
        Some(Self { x, y, width, height })
    }
}

#[cfg(test)]
#[path = "window_bounds_tests.rs"]
mod tests;
