//! Only the main window keeps its placement. Popouts and the updater have their own sizing.
use crate::window_bounds::{Bounds, Screen};
use tauri::{Manager, RunEvent, Runtime, WindowEvent};

pub fn restore<R: Runtime>(app: &tauri::App<R>) -> Option<()> {
    let saved = Bounds::load(&app.path().app_local_data_dir().ok()?)?;
    let window = app.get_webview_window("main")?;
    let config = app.config().app.windows.iter().find(|w| w.label == "main")?;
    let minimum = (config.min_width.unwrap_or(1.) as u32, config.min_height.unwrap_or(1.) as u32);
    let screens: Vec<_> = window.available_monitors().ok()?.iter().map(|monitor| {
        let work = monitor.work_area();
        Screen {
            area: Bounds {
                x: work.position.x,
                y: work.position.y,
                width: work.size.width,
                height: work.size.height,
            },
            scale: monitor.scale_factor(),
        }
    }).collect();
    let inner = window.inner_size().ok()?;
    let outer = window.outer_size().ok()?;
    let frame = (outer.width.saturating_sub(inner.width), outer.height.saturating_sub(inner.height));
    let bounds = saved.fit(&screens, minimum, frame)?;
    // Some compositors choose the position themselves. Still restore the size there.
    let _ = window.set_position(tauri::PhysicalPosition::new(bounds.x, bounds.y));
    window.set_size(tauri::LogicalSize::new(bounds.width, bounds.height)).ok()
}

fn normal<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<Bounds> {
    let window = app.get_webview_window("main")?;
    if window.is_minimized().ok()? || window.is_maximized().ok()? || window.is_fullscreen().ok()? {
        return None;
    }
    let size = window.inner_size().ok()?.to_logical::<u32>(window.scale_factor().ok()?);
    let origin = window.outer_position().ok()?;
    (size.width > 0 && size.height > 0).then_some(Bounds {
        x: origin.x,
        y: origin.y,
        width: size.width,
        height: size.height,
    })
}

// Keep the last normal rectangle in memory during a drag. By Exit the window may be gone.
pub fn track<R: Runtime>(app: &tauri::AppHandle<R>, event: &RunEvent, last: &mut Option<Bounds>) {
    match event {
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::CloseRequested { .. },
            ..
        } if label == "main" => {
            if let Some(bounds) = normal(app) {
                *last = Some(bounds);
            }
        }
        RunEvent::Exit => {
            if let (Some(bounds), Ok(dir)) = (last, app.path().app_local_data_dir()) {
                bounds.save(&dir);
            }
        }
        _ => {}
    }
}
