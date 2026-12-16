use super::*;

const MIN: (u32, u32) = (390, 400);
const MAIN: Screen = Screen {
    area: Bounds { x: 0, y: 30, width: 1280, height: 800 },
    scale: 1.,
};

#[test]
fn a_fresh_launch_reads_the_last_normal_window() {
    let dir = std::env::temp_dir().join(format!("window-bounds-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    assert_eq!(Bounds::load(&dir), None);
    for (width, height) in [(1100, 725), (1200, 775)] {
        let normal = Bounds { x: 45, y: 35, width, height };
        normal.save(&dir);
        assert_eq!(Bounds::load(&dir), Some(normal));
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn removing_a_display_keeps_the_frame_inside_the_remaining_work_area() {
    let old = Bounds { x: -1500, y: 300, width: 1500, height: 900 };
    let restored = old.fit(&[MAIN], MIN, (10, 25)).unwrap();
    assert_eq!(restored, Bounds { x: 0, y: 30, width: 1270, height: 775 });
}

#[test]
fn a_scaled_secondary_display_keeps_logical_size_and_respects_minimums() {
    let left = Screen {
        area: Bounds { x: -2000, y: 0, width: 2000, height: 1800 },
        scale: 2.,
    };
    let old = Bounds { x: -1800, y: 100, width: 950, height: 200 };
    assert_eq!(old.fit(&[MAIN, left], MIN, (0, 0)), Some(Bounds {
        x: -1900, y: 100, width: 950, height: 400,
    }));
}
