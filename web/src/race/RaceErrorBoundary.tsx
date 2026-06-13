import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  // Rendered instead of the children if they throw during render/commit. We use
  // it to swap the 3D renderer for the 2D lane view so the race is never blank.
  fallback: ReactNode;
  children: ReactNode;
}

interface State {
  failed: boolean;
}

// RaceErrorBoundary keeps a three.js render-time crash from blanking the whole
// app. React lazy/Suspense does not catch errors thrown while rendering, and a
// bad GPU/driver can make the WebGL renderer throw synchronously; this catches
// that and shows the GPU-free 2D fallback instead. (Async failures inside the
// renderer's own effect are reported separately via Race3D's onError prop —
// error boundaries don't see those.)
export class RaceErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Surface the real cause so a failing client (e.g. Windows) can be diagnosed
    // from the console instead of just seeing the fallback.
    console.error("Race3D crashed, falling back to 2D view:", error, info.componentStack);
  }

  render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
