/** Hands the shell the invented mail, as the demo's page does while it loads (`app/(product)/demo/DemoShell.tsx`). */
import { FixturesAdapter } from "@ohmail/testing/adapter";
import { giveDemoWorld } from "@ohmail/app-logic/session/demo-world";

giveDemoWorld(() => new FixturesAdapter());
