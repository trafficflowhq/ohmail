use super::*;

#[test]
fn only_calendar_extensions_are_opened() {
    assert!(is_calendar_path(Path::new("meeting.ics")));
    assert!(is_calendar_path(Path::new("meeting.ICAL")));
    assert!(!is_calendar_path(Path::new("meeting.txt")));
}

#[test]
fn startup_and_single_instance_arguments_route_only_calendar_files() {
    let paths = calendar_paths(["ohmail", "meeting.ics", "notes.txt", "other.ICAL", "ohmail:meeting.ics"]);
    assert_eq!(paths, vec![PathBuf::from("meeting.ics"), PathBuf::from("other.ICAL")]);
}
