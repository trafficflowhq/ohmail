/** React's own JSX functions under names of this build, so the minifier shortens every call of them. No wrapper. */
import * as runtime from "react/jsx-runtime";

export const { jsx, jsxs, Fragment } = runtime;
