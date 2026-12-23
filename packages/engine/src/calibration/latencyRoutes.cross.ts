export type LatencyRoute = {
  outputLatencyFrameCount: number;
  processed?: boolean;
};

export const isSameLatencyRoute = (
  route: LatencyRoute,
  other: LatencyRoute,
  toleranceFrameCount: number,
): boolean => {
  const processed = route.processed ?? false;
  if (processed !== (other.processed ?? false)) {
    return false;
  }
  return (
    processed ||
    Math.abs(route.outputLatencyFrameCount - other.outputLatencyFrameCount) <=
      toleranceFrameCount
  );
};

export type LatencyRouteOptions = {
  toleranceFrameCount: number;
  maxCount: number;
};

export const findLatencyRoute = <Route extends LatencyRoute>(
  routes: readonly Route[],
  outputLatencyFrameCount: number,
  processed: boolean,
  options: LatencyRouteOptions,
): Route | undefined =>
  routes.find((route) =>
    isSameLatencyRoute(
      route,
      { outputLatencyFrameCount, processed },
      options.toleranceFrameCount,
    ),
  );

export const putLatencyRoute = <Route extends LatencyRoute>(
  routes: readonly Route[],
  route: Route,
  options: LatencyRouteOptions,
): Route[] =>
  [
    route,
    ...routes.filter(
      (other) => !isSameLatencyRoute(route, other, options.toleranceFrameCount),
    ),
  ].slice(0, options.maxCount);
