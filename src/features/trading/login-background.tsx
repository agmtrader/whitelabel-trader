import { useEffect, useId, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  AppState,
  StyleSheet,
  View,
} from "react-native";
import Svg, { Defs, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import { usePrototype } from "@/features/prototype/context";

// Port of agm-hub's application landing grid, animated without a pointer.
export function LoginBackground() {
  const { colors, isDark } = usePrototype();
  const gradientId = useId();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [reducedMotion, setReducedMotion] = useState(true);
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted) setReducedMotion(value);
    });
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReducedMotion,
    );
    const state = AppState.addEventListener("change", (value) =>
      setActive(value === "active"),
    );
    return () => {
      mounted = false;
      motion.remove();
      state.remove();
    };
  }, []);
  const cell = size.width < 640 ? 64 : 48;
  const rows =
    Math.ceil(size.height / cell) + Math.ceil((size.width * 0.22) / cell) + 4;
  const columns = Math.ceil(size.width / cell) + 2;
  const width = columns * cell;
  const height = rows * cell;
  const grid = [
    ...Array.from(
      { length: columns + 1 },
      (_, x) => `M${x * cell},0V${height}`,
    ),
    ...Array.from({ length: rows + 1 }, (_, y) => `M0,${y * cell}H${width}`),
  ].join(" ");
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}
      onLayout={({ nativeEvent: { layout } }) =>
        setSize({ width: layout.width, height: layout.height })
      }
    >
      <View
        style={{
          position: "absolute",
          top: -(height - size.height) / 2,
          left: -cell,
          width,
          height,
          transform: [{ skewY: "12deg" }],
        }}
      >
        {Array.from({ length: 18 }, (_, index) => (
          <GridSquare
            key={`${columns}-${rows}-${index}`}
            index={index}
            cell={cell}
            x={(index * 7 + Math.floor(index / 3) * 3) % columns}
            y={(index * 5 + Math.floor(index / 4)) % rows}
            animate={active && !reducedMotion}
            orange={colors.primary}
          />
        ))}
        <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
          <Path
            d={grid}
            fill="none"
            stroke={isDark ? "#a1a1aa" : "#9ca3af"}
            strokeOpacity={0.22}
            strokeWidth={0.7}
          />
        </Svg>
      </View>
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
        <Defs>
          <RadialGradient id={gradientId} cx="50%" cy="46%" rx="72%" ry="72%">
            <Stop offset="0" stopColor={colors.bg} stopOpacity={0.1} />
            <Stop offset="0.65" stopColor={colors.bg} stopOpacity={0.4} />
            <Stop offset="1" stopColor={colors.bg} stopOpacity={1} />
          </RadialGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  );
}

function GridSquare({
  index,
  x,
  y,
  cell,
  animate,
  orange,
}: {
  index: number;
  x: number;
  y: number;
  cell: number;
  animate: boolean;
  orange: string;
}) {
  const [progress] = useState(() => new Animated.Value(index % 2));
  useEffect(() => {
    if (!animate) {
      progress.setValue(index % 2);
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.delay(index * 170),
        Animated.timing(progress, {
          toValue: 1,
          duration: 2200,
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(progress, {
          toValue: 0,
          duration: 2200,
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [animate, index, progress]);
  return (
    <View
      style={{
        position: "absolute",
        left: x * cell,
        top: y * cell,
        width: cell,
        height: cell,
        opacity: 0.28,
      }}
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: orange, opacity: progress },
        ]}
      />
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: "#7dd3fc",
            opacity: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [1, 0],
            }),
          },
        ]}
      />
    </View>
  );
}
