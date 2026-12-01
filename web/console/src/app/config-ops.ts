/**
 * config-ops.ts — 整份 sing-box config.json 的结构化操作纯函数统一出口。
 * 按职责拆分为 config-core / config-tun / config-tag-normalize / config-regroup / config-pool-ops。
 */

export * from './config-core';
export * from './config-tun';
export * from './config-tag-normalize';
export * from './config-regroup';
export * from './config-pool-ops';
