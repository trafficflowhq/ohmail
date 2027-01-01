use super::Reopen;

const NOTHING: [&str; 0] = [];

#[test]
fn an_app_that_stays_answers_a_second_start_itself() {
    let app = Reopen::new();
    assert!(!app.keep(["mailto:ada@lovelace.example"]), "the running app was not asked to show itself");
    assert!(!app.asked());
}

#[test]
fn a_link_that_comes_while_the_app_closes_is_what_the_new_copy_starts_with() {
    let app = Reopen::new();
    app.closing();
    assert!(!app.asked(), "a close alone started the app again");
    assert!(app.keep(NOTHING));
    assert!(app.keep(["mailto:ada@lovelace.example"]));
    assert!(app.keep(NOTHING), "a plain start after the link was answered by the closing copy");
    assert_eq!(app.take(), Some(vec!["mailto:ada@lovelace.example".to_string()]));
    assert_eq!(app.take(), None, "one ask started two copies");
}

#[test]
fn a_plain_start_while_the_app_closes_starts_it_with_nothing() {
    let app = Reopen::new();
    app.closing();
    assert!(app.keep(NOTHING));
    assert_eq!(app.take(), Some(vec![]));
}
