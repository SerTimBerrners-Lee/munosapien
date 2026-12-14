pub const GRAM: i64 = 1_000_000_000;
pub const MAX_RATE: i64 = 1_000 * GRAM;

pub fn quote(rate: i64, seconds: i32) -> i64 {
    (rate * i64::from(seconds) + 3_599) / 3_600
}

#[derive(Debug, PartialEq)]
pub struct Split {
    pub paid: i64,
    pub fee: i64,
    pub payout: i64,
    pub refund: i64,
}

pub fn split(held: i64, rate: i64, seconds: i32) -> Split {
    let paid = quote(rate, seconds).clamp(0, held);
    let fee = paid / 10;
    Split {
        paid,
        fee,
        payout: paid - fee,
        refund: held - paid,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_hour() {
        assert_eq!(
            split(10 * GRAM, 10 * GRAM, 2160),
            Split {
                paid: 6 * GRAM,
                fee: 600_000_000,
                payout: 5_400_000_000,
                refund: 4 * GRAM
            }
        );
    }
    #[test]
    fn conservation() {
        for rate in [GRAM / 100, GRAM + 7, MAX_RATE] {
            let reserved = quote(rate, 7200);
            for duration in 0..=14400 {
                let s = split(reserved, rate, duration);
                assert_eq!(s.payout + s.fee + s.refund, reserved);
                assert_eq!(s.fee, s.paid / 10);
                assert!(s.refund >= 0 && s.payout >= 0);
            }
        }
    }
}
