#[cfg(test)]
mod tests {
    use musetric_native_engine::messenger::non_finite_name;

    #[test]
    fn words_that_are_not_finite_travel_by_name() {
        assert_eq!(non_finite_name(f64::INFINITY), Some("Infinity"));
        assert_eq!(non_finite_name(f64::NEG_INFINITY), Some("-Infinity"));
        assert_eq!(non_finite_name(f64::NAN), Some("NaN"));
        for finite in [0.0, -0.0, 1.5, -48_000.0, f64::MAX, f64::MIN_POSITIVE] {
            assert_eq!(non_finite_name(finite), None, "{finite} is finite");
        }
    }
}
