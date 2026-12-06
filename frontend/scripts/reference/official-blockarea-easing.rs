//! 官方谱面格式的噪域缓动编号参考。

pub fn ease(code: u8, t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    match code {
        0 => t,
        1 => 1. - (t * std::f32::consts::FRAC_PI_2).cos(),
        2 => (t * std::f32::consts::FRAC_PI_2).sin(),
        3 => -((std::f32::consts::PI * t).cos() - 1.) / 2.,
        4 => t * t,
        5 => 1. - (1. - t) * (1. - t),
        6 => {
            if t < 0.5 {
                2. * t * t
            } else {
                1. - (-2. * t + 2.) * (-2. * t + 2.) / 2.
            }
        }
        7 => t * t * t,
        8 => 1. - (1. - t).powi(3),
        9 => {
            if t < 0.5 {
                4. * t * t * t
            } else {
                1. - (-2. * t + 2.).powi(3) / 2.
            }
        }
        10 => t.powi(4),
        11 => 1. - (1. - t).powi(4),
        12 => {
            if t < 0.5 {
                8. * t.powi(4)
            } else {
                1. - (-2. * t + 2.).powi(4) / 2.
            }
        }
        13 => 0.,
        14 => 1.,
        // 15 = AnimationCurve：谱面未提供曲线数据，退化为线性
        _ => t,
    }
}
