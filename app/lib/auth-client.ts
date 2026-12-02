"use client";
import { createAuthClient } from "better-auth/react";
import { anonymousClient } from "better-auth/client/plugins";
import { organizationClient } from "better-auth/client/plugins";
import { withBase } from "@/app/lib/base-path";
export const authClient = createAuthClient({ basePath: withBase("/api/auth"), plugins: [organizationClient(), anonymousClient()] });
