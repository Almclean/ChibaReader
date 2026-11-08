//! The process side of native read aloud (#98), kept free of Tauri so it can be tested on its
//! own, against a stand-in `spd-say`: speak one utterance and return when it has been spoken,
//! or as soon as it is stopped; stop by ending the waiting client and cancelling the daemon.

use std::io::Write;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The utterance being spoken, if any: shared between `speak` (waiting) and `stop`.
pub type Slot = Arc<Mutex<Option<Child>>>;

/// Speak `text` (written to stdin) with `spd` and these arguments; returns when the client
/// exits, or once `stop` has taken it.
pub fn speak(spd: &Path, args: &[String], text: &str, slot: &Slot) -> std::io::Result<()> {
    let mut child = Command::new(spd)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(text.as_bytes())?;
    } // stdin closes here: spd-say reads to EOF, then speaks.
    *slot.lock().unwrap() = Some(child);
    loop {
        let mut guard = slot.lock().unwrap();
        match guard.as_mut() {
            // Stopped: `stop` took the child.
            None => return Ok(()),
            Some(child) => {
                if !matches!(child.try_wait(), Ok(None)) {
                    *guard = None;
                    return Ok(());
                }
            }
        }
        drop(guard);
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// Stop now: end the waiting client, then cancel whatever the daemon is still saying.
pub fn stop(spd: Option<&Path>, slot: &Slot) {
    if let Some(mut child) = slot.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    if let Some(spd) = spd {
        let _ = Command::new(spd).arg("-C").status();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::time::Instant;

    /// A stand-in spd-say: records its arguments and stdin, "speaks" for `secs` seconds; `-C`
    /// records a cancel.
    fn fake_spd(dir: &Path, secs: f32) -> std::path::PathBuf {
        let path = dir.join("spd-say");
        let d = dir.display();
        std::fs::write(
            &path,
            format!(
                "#!/bin/sh\nif [ \"$1\" = \"-C\" ]; then echo cancel >> {d}/log; exit 0; fi\n\
                 echo \"$@\" >> {d}/log\ncat > {d}/text\nsleep {secs}\n"
            ),
        )
        .unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("chiba-spd-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn speaks_text_from_stdin_and_returns_when_spoken() {
        let dir = temp_dir("speak");
        let spd = fake_spd(&dir, 0.6);
        let slot = Slot::default();
        let args = vec![
            "-w".into(),
            "-e".into(),
            "-r".into(),
            "0".into(),
            "-l".into(),
            "en".into(),
        ];
        let t = Instant::now();
        speak(&spd, &args, "-- not an option. Hello.", &slot).unwrap();
        let elapsed = t.elapsed();
        assert!(
            elapsed >= Duration::from_millis(550),
            "waited for the speech: {elapsed:?}"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("log")).unwrap().trim(),
            "-w -e -r 0 -l en"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("text")).unwrap(),
            "-- not an option. Hello."
        );
        assert!(slot.lock().unwrap().is_none());
    }

    #[test]
    fn stop_ends_the_utterance_at_once_and_cancels_the_daemon() {
        let dir = temp_dir("stop");
        let spd = fake_spd(&dir, 5.0);
        let slot = Slot::default();
        let (s, sl) = (spd.clone(), slot.clone());
        let t = Instant::now();
        let speaking = std::thread::spawn(move || {
            speak(&s, &["-w".into(), "-e".into()], "A long sentence.", &sl)
        });
        std::thread::sleep(Duration::from_millis(300));
        stop(Some(&spd), &slot);
        speaking.join().unwrap().unwrap();
        assert!(
            t.elapsed() < Duration::from_secs(2),
            "returned promptly: {:?}",
            t.elapsed()
        );
        assert!(
            std::fs::read_to_string(dir.join("log"))
                .unwrap()
                .contains("cancel")
        );
    }
}
