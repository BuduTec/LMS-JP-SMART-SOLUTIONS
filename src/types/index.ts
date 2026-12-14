export type UserRole = 'student' | 'instructor' | 'admin' | 'super_admin';
export type CourseStatus = 'draft' | 'coming_soon' | 'published' | 'archived';
export type CoursePace = 'live' | 'self_paced';
export type LessonType = 'video' | 'text' | 'pdf' | 'resource' | 'live_class' | 'quiz';
export type PaymentStatus = 'pending' | 'successful' | 'failed' | 'refunded';
export type SubmissionStatus = 'submitted' | 'reviewed' | 'approved' | 'revision_requested';
export type DifficultyLevel = 'beginner' | 'intermediate' | 'advanced';
export type QuestionType = 'multiple_choice' | 'true_false' | 'multiple_answer';
export type DiscountType = 'percentage' | 'fixed';
export type DiscountAppliesTo = 'all' | 'course';

export interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  role: UserRole;
  bio: string | null;
  phone: string | null;
  is_active: boolean;
  email_verified: boolean;
  created_at: string;
  updated_at: string;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  sort_order: number;
  created_at: string;
}

export interface Course {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  short_description: string | null;
  image_url: string | null;
  category_id: string | null;
  category?: Category;
  instructor_id: string | null;
  instructor?: Profile;
  /** Display name entered by admins (DB column instructor_name). The DB type has it; it was missing here, which hid real mistakes. */
  instructor_name: string | null;
  status: CourseStatus;
  price: number | null;
  currency: string;
  /**
   * Per-currency prices (migration 20261210000001, extended with
   * compare_at_amount in 20261213000001). Present when the query embeds
   * course_prices(currency, amount, compare_at_amount); absent on older
   * selects, in which case the single price/currency above is the only price.
   */
  course_prices?: {
    currency: string;
    amount: number;
    compare_at_amount?: number | null;
  }[] | null;
  /**
   * Extra slideshow slides (migration 20261214000004), in admin order.
   * The cover (image_url) is always slide 1; these follow it.
   */
  course_images?: {
    id: string;
    image_url: string;
    sort_order: number;
    created_at?: string;
  }[] | null;
  duration_text: string | null;
  difficulty_level: DifficultyLevel | null;
  mode: string;
  /** How the course is delivered (DB column courses.pace, migration
      20261209000002): scheduled live classes, or recorded lessons the
      student works through at their own pace. 'live' is the default, so
      every course created before this field existed is a live course.
      Duration stays a separate, optional free-text field. */
  pace: CoursePace;
  learning_objectives: string[] | null;
  requirements: string[] | null;
  target_audience: string | null;
  is_featured: boolean;
  /** Student discussion ("talk") in the course community. Default false. Optional: legacy seeded Course literals predate the column. */
  talk_enabled?: boolean;
  total_lessons: number;
  total_duration_minutes: number;
  sort_order: number;
  meta_title: string | null;
  meta_description: string | null;
  created_at: string;
  updated_at: string;
  modules?: Module[];
  enrolment_count?: number;
}

export interface Module {
  id: string;
  course_id: string;
  title: string;
  description: string | null;
  sort_order: number;
  is_published: boolean;
  created_at: string;
  updated_at: string;
  lessons?: Lesson[];
}

export interface Lesson {
  id: string;
  module_id: string;
  course_id: string;
  title: string;
  description: string | null;
  type: LessonType;
  content: string | null;
  duration_minutes: number | null;
  video_cf_uid: string | null;
  /** 11-character ID of the lesson's Unlisted YouTube video (YouTube hosting decision, 9 Dec 2026). Null when no video is attached. */
  video_youtube_id: string | null;
  video_provider: string;
  video_status: string;
  video_duration_seconds: number | null;
  is_preview: boolean;
  is_published: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  resources?: LessonResource[];
  progress?: LessonProgress;
}

export interface LessonResource {
  id: string;
  lesson_id: string;
  title: string;
  file_url: string;
  file_type: string | null;
  file_size_bytes: number | null;
  is_downloadable: boolean;
  sort_order: number;
  created_at: string;
}

export interface Enrolment {
  id: string;
  student_id: string;
  course_id: string;
  payment_id: string | null;
  enrolled_at: string;
  expires_at: string | null;
  is_active: boolean;
  enrolled_by: string | null;
  notes: string | null;
  course?: Course;
  student?: Profile;
  payment?: Payment;
}

export interface Payment {
  id: string;
  student_id: string;
  course_id: string;
  payment_reference: string;
  paystack_transaction_id: string | null;
  amount: number;
  currency: string;
  status: PaymentStatus;
  discount_code?: string | null;
  discount_amount?: number | null;
  metadata: Record<string, unknown> | null;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  course?: Course;
  student?: Profile;
}

export interface DiscountCode {
  id: string;
  code: string;
  discount_type: DiscountType;
  value: number;
  applies_to: DiscountAppliesTo;
  course_id: string | null;
  max_uses: number | null;
  used_count: number;
  valid_from: string | null;
  valid_until: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  course?: Course;
}

export interface LessonProgress {
  student_id: string;
  lesson_id: string;
  course_id: string;
  completed: boolean;
  completed_at: string | null;
  watch_duration_seconds: number;
  last_position_seconds: number;
  created_at: string;
  updated_at: string;
}

export interface CourseCompletion {
  id: string;
  student_id: string;
  course_id: string;
  completed_at: string;
  score: number | null;
}

export interface Assessment {
  id: string;
  lesson_id: string | null;
  course_id: string;
  title: string;
  description: string | null;
  pass_mark: number;
  time_limit_minutes: number | null;
  max_attempts: number | null;
  show_answers_after_submit: boolean;
  is_published: boolean;
  created_at: string;
  updated_at: string;
  questions?: Question[];
  course?: Course;
}

export interface Question {
  id: string;
  assessment_id: string;
  question_text: string;
  question_type: QuestionType;
  explanation: string | null;
  marks: number;
  sort_order: number;
  created_at: string;
  options?: QuestionOption[];
}

export interface QuestionOption {
  id: string;
  question_id: string;
  option_text: string;
  is_correct: boolean;
  sort_order: number;
}

export interface AssessmentAttempt {
  id: string;
  assessment_id: string;
  student_id: string;
  score: number | null;
  passed: boolean | null;
  started_at: string;
  submitted_at: string | null;
  time_taken_seconds: number | null;
  assessment?: Assessment;
  answers?: AttemptAnswer[];
}

export interface AttemptAnswer {
  id: string;
  attempt_id: string;
  question_id: string;
  selected_option_ids: string[];
  is_correct: boolean | null;
  marks_awarded: number;
}

export interface Assignment {
  id: string;
  course_id: string;
  lesson_id: string | null;
  title: string;
  description: string | null;
  deadline: string | null;
  max_marks: number | null;
  allowed_file_types: string[] | null;
  max_file_size_mb: number;
  is_published: boolean;
  created_at: string;
}

export interface AssignmentSubmission {
  id: string;
  assignment_id: string;
  student_id: string;
  file_url: string | null;
  notes: string | null;
  status: SubmissionStatus;
  marks_awarded: number | null;
  feedback: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
}

export interface Announcement {
  id: string;
  author_id: string;
  title: string;
  body: string;
  course_id: string | null;
  is_global: boolean;
  published_at: string | null;
  created_at: string;
  author?: Profile;
  course?: Course;
}

export interface Notification {
  id: string;
  user_id: string;
  title: string;
  body: string;
  link: string | null;
  is_read: boolean;
  created_at: string;
}

export interface PlatformSettings {
  id: number;
  certificates_enabled: boolean;
  quizzes_enabled: boolean;
  assignments_enabled: boolean;
  discussions_enabled: boolean;
  live_classes_enabled: boolean;
  reviews_enabled: boolean;
  ratings_enabled: boolean;
  coupons_enabled: boolean;
  prerequisites_enabled: boolean;
  drip_content_enabled: boolean;
  announcements_enabled: boolean;
  instructor_accounts_enabled: boolean;
  /** Course communities UI + routes (Phase 3). Replaces discussions_enabled. Optional: older settings snapshots predate the column. */
  communities_enabled?: boolean;
  maintenance_mode: boolean;
  academy_name: string;
  academy_description: string | null;
  support_email: string | null;
  support_phone: string | null;
  updated_at: string;
  updated_by: string | null;
}

export interface Certificate {
  id: string;
  student_id: string;
  course_id: string;
  certificate_number: string;
  issued_at: string;
  revoked_at: string | null;
  revocation_reason: string | null;
  is_valid: boolean;
  metadata: Record<string, unknown> | null;
  student?: Profile;
  course?: Course;
}

export interface AuditLog {
  id: string;
  user_id: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  details: Record<string, unknown> | null;
  ip_address: string | null;
  created_at: string;
  user?: Profile;
}

export interface VideoAccessLog {
  id: string;
  student_id: string;
  lesson_id: string;
  token_issued_at: string;
  token_expires_at: string | null;
  ip_address: string | null;
}

export interface CommunityPost {
  id: string;
  course_id: string;
  author_id: string;
  title: string;
  body: string;
  is_pinned: boolean;
  is_locked: boolean;
  created_at: string;
  updated_at: string;
  author?: Profile;
  reply_count?: number;
}

export interface CommunityReply {
  id: string;
  post_id: string;
  author_id: string;
  body: string;
  created_at: string;
  updated_at: string;
  author?: Profile;
}

export interface CommunityModerator {
  id: string;
  course_id: string;
  user_id: string;
  created_at: string;
  user?: Profile;
}

export interface CommunityReport {
  id: string;
  post_id: string | null;
  reply_id: string | null;
  reporter_id: string;
  reason: string;
  created_at: string;
  reporter?: Profile;
}
