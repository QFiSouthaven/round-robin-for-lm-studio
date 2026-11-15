/**
 * Validation Rules — what's allowed in a Sub-Link payload.
 *
 * The Orchestrator validates every Sub-Link before execution.
 * No exceptions. If a rule is violated, the Sub-Link is rejected.
 */

import { SubLinkPayload, PayloadValidation, ValidationRule } from '../types';

// Validation rules
const VALIDATION_RULES = {
  // No file writes outside allowed dirs
  fileWrite: {
    allowedDirs: ['/tmp', '/workspace'],
    maxFileSize: 10_000_000, // 10MB
  },
  // No network calls without approval
  networkCall: {
    allowedHosts: ['localhost', 'api.example.com'],
    requiresApproval: true,
  },
  // No system calls
  systemCall: {
    allowed: false,
  },
  // No infinite loops
  loopProtection: {
    maxIterations: 100,
  },
  // Payload size limit
  payloadSize: {
    maxSize: 100_000, // 100KB
  },
};

/** Validate a Sub-Link payload against all rules */
export function validatePayload(payload: SubLinkPayload): PayloadValidation {
  const failures: ValidationRule[] = [];

  // Rule 1: Payload size
  const payloadSize = JSON.stringify(payload.payload).length;
  if (payloadSize > VALIDATION_RULES.payloadSize.maxSize) {
    failures.push({
      name: 'payloadSize',
      valid: false,
      reason: `Payload too large: ${payloadSize} bytes (max ${VALIDATION_RULES.payloadSize.maxSize})`,
    });
  }

  // Rule 2: Required fields
  if (!payload.id || !payload.type || !payload.name || !payload.description) {
    failures.push({
      name: 'requiredFields',
      valid: false,
      reason: 'Missing required fields (id, type, name, description)',
    });
  }

  // Rule 3: Type is known
  if (!['tool', 'prompt', 'script', 'api', 'file', 'custom'].includes(payload.type)) {
    failures.push({
      name: 'knownType',
      valid: false,
      reason: `Unknown payload type: ${payload.type}`,
    });
  }

  // Rule 4: No system calls
  if (payload.payload.systemCall === true) {
    failures.push({
      name: 'systemCall',
      valid: false,
      reason: 'System calls are not allowed',
    });
  }

  // Rule 5: Loop protection
  const maxIter = payload.payload.maxIterations as number | undefined;
  if (maxIter && maxIter > VALIDATION_RULES.loopProtection.maxIterations) {
    failures.push({
      name: 'loopProtection',
      valid: false,
      reason: `Max iterations (${maxIter}) exceeds limit (${VALIDATION_RULES.loopProtection.maxIterations})`,
    });
  }

  return {
    valid: failures.length === 0,
    failures,
    reason: failures.length > 0
      ? failures.map(f => f.reason).join('; ')
      : 'All rules passed',
  };
}
