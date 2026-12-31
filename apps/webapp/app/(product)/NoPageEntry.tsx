"use client";

import dynamic from "next/dynamic";
import { loadAgain } from "../load-again";

export const NoPageEntry = dynamic(
  () => loadAgain(() => import("./NoPageRoute").then((module) => module.NoPageRoute)),
);
