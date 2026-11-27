import { z } from 'zod';

export const ForgotPasswordRequestSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
});

export type ForgotPasswordRequest = z.infer<typeof ForgotPasswordRequestSchema>;

export const ResetPasswordRequestSchema = z.object({
  token: z.string().min(16, 'Reset token is invalid or missing'),
  newPassword: z.string().min(8, 'Password must be at least 8 characters').max(128, 'Password must not exceed 128 characters'),
});

export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequestSchema>;

export const VerifyEmailRequestSchema = z.object({
  token: z.string().min(16, 'Verification token is invalid or missing'),
});

export type VerifyEmailRequest = z.infer<typeof VerifyEmailRequestSchema>;

export const ResendVerificationRequestSchema = z.object({
  email: z.string().email('Please enter a valid email address').optional(),
});

export type ResendVerificationRequest = z.infer<typeof ResendVerificationRequestSchema>;

export const DeleteAccountRequestSchema = z.object({
  password: z.string().min(1, 'Password is required to confirm account deletion'),
});

export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;

export interface EmailVerificationStatusDto {
  email: string;
  isVerified: boolean;
  verifiedAt: string | null;
}
