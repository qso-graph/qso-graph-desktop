// SPDX-License-Identifier: GPL-3.0-or-later
#![deny(unsafe_code)]

#[cfg(feature = "addon")]
use napi_derive::napi;
use qso_graph_grid::{Locator, Position, Precision};

#[cfg_attr(feature = "addon", napi(object))]
pub struct GridBounds {
    pub south: f64,
    pub west: f64,
    pub north: f64,
    pub east: f64,
}

#[cfg_attr(feature = "addon", napi(object))]
pub struct GridPosition {
    pub latitude: f64,
    pub longitude: f64,
}

impl From<Position> for GridPosition {
    fn from(position: Position) -> Self {
        Self {
            latitude: position.latitude(),
            longitude: position.longitude(),
        }
    }
}

// Preserve String.trim() at the edges of the Location editor's grid entries.
fn trim_grid(grid: &str) -> &str {
    grid.trim_matches(|ch| {
        matches!(ch,
        '\u{0009}'..='\u{000D}' | ' ' | '\u{00A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}'
        | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
    })
}

#[cfg_attr(feature = "addon", napi)]
pub fn grid_bounds(grid: String, county_preview: Option<bool>) -> Option<GridBounds> {
    let preview = county_preview.unwrap_or(false);
    let entry = if preview {
        trim_grid(grid.split(',').next()?)
    } else {
        &grid
    };
    let locator = Locator::parse(entry).ok()?;
    if preview && locator.precision() == Precision::Field {
        return None;
    }
    let bounds = locator.bounds();
    Some(GridBounds {
        south: bounds.south,
        west: bounds.west,
        north: bounds.north,
        east: bounds.east,
    })
}

#[cfg_attr(feature = "addon", napi)]
pub fn grid_centre(grid: String) -> Option<GridPosition> {
    Some(Locator::parse(&grid).ok()?.centre().into())
}

#[cfg_attr(feature = "addon", napi)]
pub fn grid_of(latitude: f64, longitude: f64, length: f64) -> Option<String> {
    let precision = match length {
        2.0 => Precision::Field,
        4.0 => Precision::Square,
        6.0 => Precision::Subsquare,
        8.0 => Precision::Extended,
        _ => return None,
    };
    Some(Locator::holding(Position::new(latitude, longitude).ok()?, precision).to_string())
}

#[cfg_attr(feature = "addon", napi)]
pub fn grid_position(grids: String) -> Option<GridPosition> {
    let mut entries = grids.split(',');
    let first = Locator::parse(trim_grid(entries.next()?)).ok()?.centre();
    let mut latitude = first.latitude();
    let mut longitude = first.longitude();
    let mut count = 1.0;
    for entry in entries {
        let centre = Locator::parse(trim_grid(entry)).ok()?.centre();
        // Unwrap each centre relative to the first. A half turn to the east
        // wraps west, while a half turn to the west stays there.
        let distance = (centre.longitude() - first.longitude()) / 360.0;
        let offset = if distance >= 0.5 {
            -360.0
        } else if distance < -0.5 {
            360.0
        } else {
            0.0
        };
        latitude += centre.latitude();
        longitude += centre.longitude() + offset;
        count += 1.0;
    }
    longitude /= count;
    if longitude > 180.0 {
        longitude -= 360.0;
    }
    if longitude <= -180.0 {
        longitude += 360.0;
    }
    Some(GridPosition {
        latitude: latitude / count,
        longitude,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn county_preview_uses_the_first_square_or_finer_grid() {
        let area = grid_bounds(" DN13,DN14 ".into(), Some(true)).unwrap();
        assert_eq!(
            (area.south, area.west, area.north, area.east),
            (43.0, -118.0, 44.0, -116.0)
        );
        assert!(grid_bounds("DN13,DN14".into(), None).is_none());
        assert!(grid_bounds("DN,DN14".into(), Some(true)).is_none());
        assert!(grid_bounds("DN 3,DN14".into(), Some(true)).is_none());
    }

    #[test]
    fn averages_across_the_date_line() {
        for grids in ["RJ90,AJ00", "AJ00,RJ90"] {
            let position = grid_position(grids.into()).unwrap();
            assert_eq!((position.latitude, position.longitude), (0.5, 180.0));
        }
        assert!(grid_position("RJ90,".into()).is_none());
    }

    #[test]
    fn formats_cells_at_the_edges_of_the_world() {
        assert_eq!(grid_of(90.0, 180.0, 8.0).as_deref(), Some("RR99xx99"));
        assert_eq!(grid_of(-90.0, -180.0, 8.0).as_deref(), Some("AA00aa00"));
        assert!(grid_of(f64::NAN, 0.0, 6.0).is_none());
        assert!(grid_of(0.0, 0.0, 6.5).is_none());
    }
}
