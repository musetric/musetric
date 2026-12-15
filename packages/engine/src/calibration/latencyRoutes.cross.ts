export type LatencyRoute = {
  outputLatencyFrameCount: number;
  processed?: boolean;
};

const isSameRoute = (
  route: LatencyRoute,
  outputLatencyFrameCount: number,
  processed: boolean,
  toleranceFrameCount: number,
) =>
  (route.processed ?? false) === processed &&
  Math.abs(route.outputLatencyFrameCount - outputLatencyFrameCount) <=
    toleranceFrameCount;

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
    isSameRoute(
      route,
      outputLatencyFrameCount,
      processed,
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
      (other) =>
        !isSameRoute(
          other,
          route.outputLatencyFrameCount,
          route.processed ?? false,
          options.toleranceFrameCount,
        ),
    ),
  ].slice(0, options.maxCount);
