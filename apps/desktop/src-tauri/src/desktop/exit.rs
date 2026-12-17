//! Only the shutdown task may authorize the final Tauri exit event.
#[derive(Default)]
pub(super) enum ExitState {
    #[default]
    Running,
    Stopping(i32),
    Ready,
}

#[derive(PartialEq, Debug)]
pub(super) enum Decision {
    Prevent,
    Shutdown,
    Allow,
}

impl ExitState {
    pub(super) fn request(&mut self, code: Option<i32>) -> Decision {
        let Some(code) = code else {
            return Decision::Prevent;
        };
        match self {
            Self::Running => {
                *self = Self::Stopping(code);
                Decision::Shutdown
            }
            Self::Stopping(_) => Decision::Prevent,
            Self::Ready => Decision::Allow,
        }
    }

    pub(super) fn finish(&mut self) -> i32 {
        let Self::Stopping(code) = *self else {
            unreachable!("shutdown was not started")
        };
        *self = Self::Ready;
        code
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeated_quit_waits_for_cleanup() {
        let mut state = ExitState::default();
        assert_eq!(state.request(None), Decision::Prevent);
        assert_eq!(state.request(Some(0)), Decision::Shutdown);
        assert_eq!(state.request(Some(0)), Decision::Prevent);
        assert_eq!(state.request(None), Decision::Prevent);
        let code = state.finish();
        assert_eq!(state.request(Some(code)), Decision::Allow);
    }

    #[test]
    fn server_failure_is_reissued_with_the_original_status() {
        let mut state = ExitState::default();
        assert_eq!(state.request(Some(1)), Decision::Shutdown);
        assert_eq!(state.request(Some(0)), Decision::Prevent);
        let code = state.finish();
        assert_eq!(code, 1);
        assert_eq!(state.request(Some(code)), Decision::Allow);
    }
}
