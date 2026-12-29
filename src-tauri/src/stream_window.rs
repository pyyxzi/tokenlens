//! Per-request flow control for response data sent over Tauri's ordered channel.
//! The separate acknowledgement commands can complete in a different order.

pub const CAPACITY: usize = 8;

#[derive(Default)]
pub struct StreamWindow {
    sent: u64,
    confirmed: u64,
}

impl StreamWindow {
    /// Called only after acquiring one slot, before handing the bytes to Tauri.
    pub fn reserve(&mut self) -> u64 {
        self.sent += 1;
        debug_assert!(self.sent - self.confirmed <= CAPACITY as u64);
        self.sent
    }

    /// The reader has accepted the contiguous prefix through `seq`. Return only
    /// newly acknowledged credits. Repeated and delayed confirmations are safe.
    pub fn confirm(&mut self, seq: u64) -> Result<usize, &'static str> {
        if seq == 0 || seq > self.sent {
            return Err("invalid response acknowledgement");
        }
        let released = seq.saturating_sub(self.confirmed);
        self.confirmed = self.confirmed.max(seq);
        Ok(released as usize)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn out_of_order_and_repeated_confirmations_release_each_slot_once() {
        let mut flow = StreamWindow::default();
        for seq in 1..=CAPACITY {
            assert_eq!(flow.reserve(), seq as u64);
        }
        assert_eq!(flow.confirm(4), Ok(4));
        assert_eq!(flow.confirm(3), Ok(0));
        assert_eq!(flow.confirm(4), Ok(0));
        assert_eq!(flow.reserve(), 9);
        assert_eq!(flow.confirm(9), Ok(5));
        assert_eq!(flow.confirm(8), Ok(0));
    }

    #[test]
    fn unsent_chunks_cannot_advance_the_window() {
        let mut flow = StreamWindow::default();
        assert!(flow.confirm(0).is_err());
        assert!(flow.confirm(1).is_err());
        flow.reserve();
        assert!(flow.confirm(u64::MAX).is_err());
        assert_eq!(flow.confirm(1), Ok(1));
    }

    #[test]
    fn long_streams_keep_independent_bounded_credit_counts() {
        let mut chat = StreamWindow::default();
        let mut report = StreamWindow::default();
        report.reserve();
        for batch in 1..=1024 {
            for _ in 0..CAPACITY {
                chat.reserve();
            }
            assert_eq!(chat.confirm(batch * CAPACITY as u64), Ok(CAPACITY));
        }
        assert!(report.confirm(2).is_err());
        assert_eq!(report.confirm(1), Ok(1));
    }
}
