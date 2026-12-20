import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base: the same build works on GitHub Pages (/hushroll/) and locally.
export default defineConfig({ base: "./", plugins: [react()] });
