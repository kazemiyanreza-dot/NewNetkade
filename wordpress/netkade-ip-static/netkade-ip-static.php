<?php
/**
 * Plugin Name: Netkade IP Static Form (OTP + Redesign)
 * Description: بازطراحی فرم «آی‌پی ثابت» گرویتی‌فرم ۲۴ با تأیید شماره موبایل (OTP) در خود فرم، اعتبارسنجی کد ملی و همگام‌سازی با ERP نتکده.
 * Version: 1.0.0
 * Author: Netkade
 * Text Domain: netkade-ip-static
 * Requires PHP: 8.0
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class NK_IP_Static {

	const VERSION            = '1.0.5';
	const FORM_ID            = 24;
	const PAGE_ID            = 29820;
	const PAGE_SLUG          = 'ip-static';
	const FORM_SCHEMA_VERSION = '2026-12-31-2';
	const OTP_TEMPLATE_ID    = 890051;
	const OTP_TEMPLATE_PARAM = 'OTP';
	const OTP_TTL            = 120;
	const OTP_COOLDOWN       = 60;
	const OTP_MAX_ATTEMPTS   = 5;
	const TOKEN_TTL          = 3600;
	const OTP_IP_HOURLY_LIMIT    = 15;
	const OTP_PHONE_HOURLY_LIMIT = 5;
	const VERIFY_IP_15MIN_LIMIT  = 60;
	const PHONE_DISPLAY      = '۰۳۱-۳۲۶۴۸۰۰۸';
	const PHONE_LINK         = 'tel:03132648008';
	const OTP_FIELD_ID       = 45;
	const TOKEN_FIELD_ID     = 46;

	/**
	 * Register hooks.
	 */
	public static function init() {
		add_action( 'init', array( __CLASS__, 'maybe_migrate_form' ), 20 );
		add_action( 'rest_api_init', array( __CLASS__, 'register_rest_routes' ) );
		add_action( 'wp_enqueue_scripts', array( __CLASS__, 'enqueue_assets' ) );
		add_filter( 'body_class', array( __CLASS__, 'body_class' ) );

		// Cache-safe OTP endpoints (no WP nonce: public page, AJAX responses are never cached).
		add_action( 'wp_ajax_nopriv_nk_ip_otp_send', array( __CLASS__, 'ajax_otp_send' ) );
		add_action( 'wp_ajax_nk_ip_otp_send', array( __CLASS__, 'ajax_otp_send' ) );
		add_action( 'wp_ajax_nopriv_nk_ip_otp_verify', array( __CLASS__, 'ajax_otp_verify' ) );
		add_action( 'wp_ajax_nk_ip_otp_verify', array( __CLASS__, 'ajax_otp_verify' ) );

		// Gravity Forms validation and sanitisation.
		add_filter( 'gform_field_validation_' . self::FORM_ID . '_7', array( __CLASS__, 'validate_name' ), 10, 4 );
		add_filter( 'gform_field_validation_' . self::FORM_ID . '_13', array( __CLASS__, 'validate_landline' ), 10, 4 );
		add_filter( 'gform_field_validation_' . self::FORM_ID . '_18', array( __CLASS__, 'validate_mobile' ), 10, 4 );
		add_filter( 'gform_field_validation_' . self::FORM_ID . '_19', array( __CLASS__, 'validate_national_id' ), 10, 4 );
		add_filter( 'gform_field_validation_' . self::FORM_ID . '_' . self::OTP_FIELD_ID, array( __CLASS__, 'validate_otp_code' ), 10, 4 );
		add_filter( 'gform_validation_' . self::FORM_ID, array( __CLASS__, 'validate_form' ), 10, 1 );
		add_action( 'gform_pre_submission_' . self::FORM_ID, array( __CLASS__, 'before_submission' ) );
	}

	/* ---------------------------------------------------------------------
	 * Activation / form schema migration
	 * ------------------------------------------------------------------ */

	/**
	 * One-time, versioned restructure of Gravity Form 24.
	 *
	 * The original form is stored in option `nk_ip_form_backup_v1` before any change.
	 * Also exposed via NK_IP_Static::migrate_form() for an explicit re-run after rollback.
	 */
	public static function maybe_migrate_form() {
		$current = get_option( 'nk_ip_form_schema' );
		if ( $current === self::FORM_SCHEMA_VERSION ) {
			return;
		}
		self::migrate_form( $current );
	}

	public static function migrate_form( $from = null ) {
		if ( ! class_exists( 'GFAPI' ) ) {
			return false;
		}

		$form = GFAPI::get_form( self::FORM_ID );
		if ( ! is_array( $form ) || empty( $form['fields'] ) || ! is_array( $form['fields'] ) ) {
			self::log_migration( 'error', 'form_not_found', $from );
			return false;
		}

		$ids = array();
		foreach ( $form['fields'] as $field ) {
			$ids[] = (int) self::fget( $field, 'id' );
		}

		// Already restructured? Apply idempotent fixes and stamp the schema version.
		if (
			! in_array( 36, $ids, true ) &&
			in_array( self::OTP_FIELD_ID, $ids, true ) &&
			in_array( self::TOKEN_FIELD_ID, $ids, true ) &&
			! in_array( 40, $ids, true )
		) {
			self::apply_schema_fixes( $form );
			update_option( 'nk_ip_form_schema', self::FORM_SCHEMA_VERSION, false );
			self::log_migration( 'ok', 'already_migrated_fixed', $from );
			return true;
		}

		// Keep the original form so it can be restored by an administrator.
		if ( ! get_option( 'nk_ip_form_backup_v1' ) ) {
			$backup = json_decode( wp_json_encode( $form ), true );
			update_option( 'nk_ip_form_backup_v1', is_array( $backup ) ? $backup : $form, false );
		}

		$removed       = array( 35, 36, 37, 40, 41, 44 );
		$page_fields   = array( 34, 6, 10 );
		$html_rewrites = array( 22, 26, 27, 29, 42 );

		// Locate the current mobile field before rebuilding the list.
		$field18 = null;
		foreach ( $form['fields'] as $field ) {
			if ( (int) self::fget( $field, 'id' ) === 18 ) {
				$field18 = is_object( $field ) ? clone $field : $field;
				break;
			}
		}

		if ( null === $field18 ) {
			self::log_migration( 'error', 'mobile_field_missing', $from );
			return false;
		}

		$rest = array();
		foreach ( $form['fields'] as $field ) {
			$id   = (int) self::fget( $field, 'id' );
			$type = (string) self::fget( $field, 'type' );

			if ( in_array( $id, $removed, true ) || in_array( $id, array( 18, self::OTP_FIELD_ID, self::TOKEN_FIELD_ID ), true ) ) {
				continue;
			}

			if ( in_array( $id, $page_fields, true ) ) {
				// Page visibility is no longer conditional on the removed request code.
				self::funset( $field, 'conditionalLogic' );
			} else {
				$cond = self::fget( $field, 'conditionalLogic' );
				if ( is_array( $cond ) && ! empty( $cond['rules'] ) && is_array( $cond['rules'] ) ) {
					$rules = array_values(
						array_filter(
							$cond['rules'],
							static function ( $rule ) use ( $removed ) {
								return ! in_array( (int) ( $rule['fieldId'] ?? 0 ), $removed, true );
							}
						)
					);
					if ( count( $rules ) !== count( $cond['rules'] ) ) {
						if ( empty( $rules ) ) {
							self::funset( $field, 'conditionalLogic' );
						} else {
							$cond['rules'] = $rules;
							self::fset( $field, 'conditionalLogic', $cond );
						}
					}
				}
			}

			if ( 'html' === $type && in_array( $id, $html_rewrites, true ) ) {
				self::fset( $field, 'content', self::html_content( $id ) );
			}

			$rest[] = $field;
		}

		// New page 1: verified mobile first, then the inline OTP code field and its hidden token.
		self::fset( $field18, 'pageNumber', 1 );
		self::fset( $field18, 'isRequired', true );
		self::fset( $field18, 'layoutGridColumnSpan', 12 );
		self::fset( $field18, 'description', 'کد تأیید به این شماره پیامک می‌شود.' );
		self::fset( $field18, 'cssClass', 'nk-ip-mobile' );

		$field45 = self::make_field( $field18, self::OTP_FIELD_ID, 'کد تأیید پیامکی', 'text' );
		self::fset( $field45, 'isRequired', false );
		self::fset( $field45, 'placeholder', 'کد ۶ رقمی' );
		self::fset( $field45, 'description', 'کد ۶ رقمی ارسال‌شده به شماره موبایل خود را وارد کنید.' );
		self::fset( $field45, 'maxLength', 6 );
		self::fset( $field45, 'cssClass', 'nk-otp-code' );
		self::fset( $field45, 'layoutGridColumnSpan', 12 );

		$field46 = self::make_field( $field18, self::TOKEN_FIELD_ID, 'توکن تأیید موبایل', 'hidden' );
		self::fset( $field46, 'isRequired', false );
		self::fset( $field46, 'cssClass', 'nk-otp-token' );
		self::fset( $field46, 'layoutGridColumnSpan', 12 );

		$form['fields'] = array_merge( array( $field18, $field45, $field46 ), $rest );

		if ( isset( $form['nextFieldId'] ) || array_key_exists( 'nextFieldId', $form ) ) {
			$form['nextFieldId'] = 47;
		} else {
			$form['nextFieldId'] = 47;
		}

		$result = GFAPI::update_form( $form );
		if ( is_wp_error( $result ) ) {
			self::log_migration( 'error', $result->get_error_message(), $from );
			return false;
		}
		if ( true !== $result && ! $result ) {
			self::log_migration( 'error', 'update_form_returned_false', $from );
			return false;
		}

		update_option( 'nk_ip_form_schema', self::FORM_SCHEMA_VERSION, false );
		self::log_migration( 'ok', 'migrated', $from );
		return true;
	}

	private static function log_migration( $status, $message, $from = null ) {
		$log = get_option( 'nk_ip_migration_log', array() );
		if ( ! is_array( $log ) ) {
			$log = array();
		}
		$log[] = array(
			'time'    => current_time( 'mysql' ),
			'from'    => is_scalar( $from ) ? (string) $from : '',
			'to'      => self::FORM_SCHEMA_VERSION,
			'status'  => sanitize_key( $status ),
			'message' => sanitize_text_field( (string) $message ),
		);
		$log = array_slice( $log, -25 );
		update_option( 'nk_ip_migration_log', $log, false );
	}

	/**
	 * Idempotent, non-destructive fixes for an already restructured form.
	 *
	 * The OTP code field is verified through the signed token in field 46, so Gravity
	 * Forms itself must never require it: otherwise a page navigation after a restored
	 * (already verified) state would fail with an empty code field.
	 */
	private static function apply_schema_fixes( $form ) {
		if ( ! is_array( $form ) || empty( $form['fields'] ) || ! is_array( $form['fields'] ) ) {
			return;
		}

		$fields  = $form['fields'];
		$changed = false;

		foreach ( $fields as $index => $field ) {
			$id = (int) self::fget( $field, 'id' );

			if ( 18 === $id && (bool) self::fget( $field, 'isRequired' ) !== true ) {
				self::fset( $field, 'isRequired', true );
				$changed = true;
			}

			if ( self::OTP_FIELD_ID === $id && (bool) self::fget( $field, 'isRequired' ) !== false ) {
				self::fset( $field, 'isRequired', false );
				$changed = true;
			}

			if ( in_array( $id, array( 18, self::OTP_FIELD_ID, self::TOKEN_FIELD_ID ), true ) && (int) self::fget( $field, 'pageNumber' ) !== 1 ) {
				self::fset( $field, 'pageNumber', 1 );
				$changed = true;
			}

			$fields[ $index ] = $field;
		}

		if ( ! $changed ) {
			return;
		}

		$form['fields'] = $fields;
		$result         = GFAPI::update_form( $form );

		if ( is_wp_error( $result ) ) {
			self::log_migration( 'error', 'schema_fix:' . $result->get_error_message() );
		}
	}

	private static function make_field( $source, $id, $label, $type = 'text' ) {
		$field = is_object( $source ) ? clone $source : $source;
		self::fset( $field, 'id', $id );
		self::fset( $field, 'label', $label );
		self::fset( $field, 'type', $type );
		self::fset( $field, 'pageNumber', 1 );
		self::funset( $field, 'conditionalLogic' );
		self::fset( $field, 'defaultValue', '' );
		self::fset( $field, 'description', '' );
		self::fset( $field, 'errorMessage', '' );
		self::fset( $field, 'cssClass', '' );
		self::fset( $field, 'placeholder', '' );
		self::fset( $field, 'inputs', null );
		return $field;
	}

	private static function html_content( $id ) {
		switch ( (int) $id ) {
			case 22:
				return '<div class="nk-ip-note nk-ip-note--warn"><strong>مشترک گرامی</strong><p>در حال حاضر، برای استان شما امکان سرویس‌دهی توسط سایت نتکده فعال نمی‌باشد. به زودی خدمات ما در استان شما فعال خواهد شد. از صبر و شکیبایی شما سپاسگزاریم.</p></div>';
			case 26:
				return '<div class="nk-ip-note nk-ip-note--info"><strong>راهنمای شماره مجازی فیبر نوری</strong><p>شماره مجازی فیبر نوری در زمان ثبت‌نام برای شما پیامک شده است. در صورتی که به این شماره دسترسی ندارید، لطفاً در بخش ورود اطلاعات، حتماً کد ملی ثبت‌نام‌کننده اینترنت را وارد نمایید.</p></div>';
			case 27:
				return '<div class="nk-ip-note nk-ip-note--warn"><strong>توجه بسیار مهم</strong><p>پیش از تکمیل فرم، مشترک گرامی، کلیه فیلدهای زیر شامل نام، نام خانوادگی و کدملی حتماً باید متعلق به مالک و متقاضی اصلی خط / سرویس اینترنت باشد. در صورت عدم تطابق مشخصات فردی با مالک سرویس، امکان احراز هویت و فعال‌سازی درخواست وجود نخواهد داشت.</p><p>اطلاعات متقاضی را در بخش زیر وارد فرمایید.</p></div>';
			case 29:
				return '<div class="nk-ip-note nk-ip-note--terms"><strong>شرایط ثبت درخواست</strong><p>لطفاً پیش از ثبت درخواست، شرایط زیر را مطالعه کنید:</p><ul><li>سرویس فعال اینترنت شما باید از نوع پیش‌پرداخت باشد.</li><li>مدت زمان سرویس خریداری‌شده باید دوازده ماهه باشد.</li><li>سرویس فعال باید دارای حجم و ترافیک باقیمانده باشد.</li><li>درخواست باید به نام متقاضی اینترنت ثبت گردد.</li><li>در صورت نیاز به راهنمایی یا پرسش، از طریق دکمه مشاوره تلفنی تماس بگیرید.</li></ul></div>';
			case 42:
				return '<div class="nk-ip-note nk-ip-note--summary"><strong>خرید و تمدید آی‌پی استاتیک</strong><p>لطفاً پیش از ثبت درخواست، موارد زیر را با دقت مطالعه کنید:</p><ul><li>تعرفه مخابرات جهت فعال‌سازی و تمدید آی‌پی ثابت، مبلغ ۱,۹۸۰,۰۰۰ تومان برای مدت یک سال است.</li><li>پس از تایید اطلاعات توسط کارشناسان ما، لینک پرداخت برای شما ارسال خواهد شد.</li><li>پس از پرداخت هزینه اشتراک، توسط کارشناسان ما سرویس شما اعمال خواهد شد.</li></ul><p class="nk-ip-warn"><strong>هشدار مهم:</strong> در صورت ورود اطلاعات نادرست، کارمزد سایت به هیچ عنوان عودت نخواهد شد.</p></div>';
		}
		return '';
	}

	private static function fget( $field, $key, $default = null ) {
		if ( is_object( $field ) ) {
			return isset( $field->$key ) ? $field->$key : $default;
		}
		if ( is_array( $field ) ) {
			return array_key_exists( $key, $field ) ? $field[ $key ] : $default;
		}
		return $default;
	}

	private static function fset( &$field, $key, $value ) {
		if ( is_object( $field ) ) {
			$field->$key = $value;
		} elseif ( is_array( $field ) ) {
			$field[ $key ] = $value;
		}
	}

	private static function funset( &$field, $key ) {
		if ( is_object( $field ) ) {
			unset( $field->$key );
		} elseif ( is_array( $field ) ) {
			unset( $field[ $key ] );
		}
	}

	/* ---------------------------------------------------------------------
	 * REST status (diagnostics only — no secrets)
	 * ------------------------------------------------------------------ */

	public static function register_rest_routes() {
		register_rest_route(
			'nk-ip/v1',
			'/status',
			array(
				'methods'             => 'GET',
				'callback'            => array( __CLASS__, 'rest_status' ),
				'permission_callback' => '__return_true',
			)
		);
	}

	public static function rest_status() {
		$field_ids = array();
		if ( class_exists( 'GFAPI' ) ) {
			$form = GFAPI::get_form( self::FORM_ID );
			if ( is_array( $form ) && ! empty( $form['fields'] ) ) {
				foreach ( $form['fields'] as $field ) {
					$id = (int) self::fget( $field, 'id' );
					if ( $id > 0 ) {
						$field_ids[] = $id;
					}
				}
			}
		}

		return rest_ensure_response(
			array(
				'ok'             => true,
				'version'        => self::VERSION,
				'form_id'        => self::FORM_ID,
				'schema'         => (string) get_option( 'nk_ip_form_schema', '' ),
				'field_ids'      => $field_ids,
				'sms_configured' => self::sms_api_key() !== '',
			)
		);
	}

	/* ---------------------------------------------------------------------
	 * Page / assets
	 * ------------------------------------------------------------------ */

	public static function is_target_page() {
		return is_page( self::PAGE_SLUG ) || is_page( self::PAGE_ID );
	}

	public static function body_class( $classes ) {
		if ( self::is_target_page() ) {
			$classes[] = 'nk-ip-page';
		}
		return $classes;
	}

	public static function enqueue_assets() {
		if ( ! self::is_target_page() ) {
			return;
		}

		wp_enqueue_style(
			'nk-ip-static',
			plugins_url( 'assets/ip-static.css', __FILE__ ),
			array(),
			self::VERSION
		);

		wp_enqueue_script(
			'nk-ip-static',
			plugins_url( 'assets/ip-static.js', __FILE__ ),
			array( 'jquery' ),
			self::VERSION,
			true
		);

		wp_localize_script(
			'nk-ip-static',
			'NKIP',
			array(
				'ajaxUrl'  => admin_url( 'admin-ajax.php' ),
				'formId'   => self::FORM_ID,
				'cooldown' => self::OTP_COOLDOWN,
				'otpTtl'   => self::OTP_TTL,
				'fields'   => array(
					'phone' => 18,
					'code'  => self::OTP_FIELD_ID,
					'token' => self::TOKEN_FIELD_ID,
				),
				'actions'  => array(
					'send'   => 'nk_ip_otp_send',
					'verify' => 'nk_ip_otp_verify',
				),
				'i18n'     => array(
					'sending'      => 'در حال ارسال…',
					'sendCode'     => 'دریافت کد تأیید',
					'resendCode'   => 'ارسال مجدد کد',
					'resendIn'     => 'ارسال مجدد (%s)',
					'verifying'    => 'در حال بررسی…',
					'verifyCode'   => 'تأیید کد',
					'codeSent'     => 'کد تأیید به شمارهٔ شما پیامک شد.',
					'codeExpires'  => 'اعتبار کد: %s',
					'codeExpired'  => 'اعتبار کد تمام شد؛ لطفاً کد جدید دریافت کنید.',
					'networkError' => 'ارتباط با سرور برقرار نشد. لطفاً اتصال اینترنت خود را بررسی کنید و دوباره تلاش کنید.',
					'invalidPhone' => 'شمارهٔ موبایل معتبر نیست. لطفاً شماره را به صورت ۰۹xxxxxxxxx وارد کنید.',
					'enterCode'    => 'لطفاً کد تأیید ۶ رقمی پیامک‌شده را وارد کنید.',
					'verified'     => 'شمارهٔ %s تأیید شد',
					'changePhone'  => 'تغییر شماره',
					'advance'      => 'ادامه به مرحله بعد',
					'advancing'    => 'در حال انتقال به مرحله بعد…',
				),
			)
		);
	}

	/* ---------------------------------------------------------------------
	 * OTP endpoints
	 * ------------------------------------------------------------------ */

	public static function ajax_otp_send() {
		self::ajax_setup();
		$phone = isset( $_POST['phone'] ) ? self::normalize_phone( wp_unslash( $_POST['phone'] ) ) : '';

		if ( $phone === '' ) {
			wp_send_json_error( array( 'message' => 'شمارهٔ موبایل معتبر نیست. لطفاً شماره را به صورت ۰۹xxxxxxxxx وارد کنید.' ), 400 );
		}

		$ip_hash = md5( self::client_ip() );

		$ip_usage = (int) get_transient( 'nk_ip_otp_ip_' . $ip_hash );
		if ( $ip_usage >= self::OTP_IP_HOURLY_LIMIT ) {
			wp_send_json_error( array( 'message' => 'تعداد درخواست‌های ارسال کد از حد مجاز بیشتر شده است. لطفاً کمی بعد دوباره تلاش کنید.' ), 429 );
		}

		$phone_usage = (int) get_transient( 'nk_ip_otp_ph_' . $phone );
		if ( $phone_usage >= self::OTP_PHONE_HOURLY_LIMIT ) {
			wp_send_json_error( array( 'message' => 'برای این شماره تعداد ارسال کد به حد مجاز رسیده است. لطفاً بعداً تلاش کنید.' ), 429 );
		}

		$cooldown_until = (int) get_transient( 'nk_ip_otp_cd_' . $phone );
		if ( $cooldown_until > time() ) {
			$wait = max( 1, $cooldown_until - time() );
			wp_send_json_error(
				array(
					'message'     => sprintf( 'کد تأیید قبلاً ارسال شده است. لطفاً %s ثانیه دیگر دوباره تلاش کنید.', self::fa_digits( $wait ) ),
					'retry_after' => $wait,
					'state'       => 'cooldown',
				),
				429
			);
		}

		$code = (string) random_int( 100000, 999999 );
		$sent = self::send_otp_sms( $phone, $code );

		if ( empty( $sent['ok'] ) ) {
			self::log_sms( 'otp', $phone, false, $sent );
			wp_send_json_error( array( 'message' => 'ارسال پیامک با خطا مواجه شد. لطفاً چند لحظه بعد دوباره تلاش کنید یا با شمارهٔ ' . self::PHONE_DISPLAY . ' تماس بگیرید.' ), 502 );
		}

		$hash = hash_hmac( 'sha256', $code, self::token_secret() . '|code' );
		set_transient(
			'nk_ip_otp_' . $phone,
			array(
				'hash'     => $hash,
				'expires'  => time() + self::OTP_TTL,
				'attempts' => 0,
			),
			self::OTP_TTL + 30
		);
		set_transient( 'nk_ip_otp_cd_' . $phone, time() + self::OTP_COOLDOWN, self::OTP_COOLDOWN );
		set_transient( 'nk_ip_otp_ip_' . $ip_hash, $ip_usage + 1, HOUR_IN_SECONDS );
		set_transient( 'nk_ip_otp_ph_' . $phone, $phone_usage + 1, HOUR_IN_SECONDS );

		self::log_sms( 'otp', $phone, true, $sent );

		wp_send_json_success(
			array(
				'message'  => 'کد تأیید به شمارهٔ ' . self::fa_digits( $phone ) . ' پیامک شد.',
				'cooldown' => self::OTP_COOLDOWN,
				'expires'  => self::OTP_TTL,
				'masked'   => self::mask_phone( $phone ),
			)
		);
	}

	public static function ajax_otp_verify() {
		self::ajax_setup();
		$phone = isset( $_POST['phone'] ) ? self::normalize_phone( wp_unslash( $_POST['phone'] ) ) : '';
		$code  = isset( $_POST['code'] ) ? preg_replace( '/\D+/', '', self::normalize_digits( wp_unslash( $_POST['code'] ) ) ) : '';

		if ( $phone === '' ) {
			wp_send_json_error( array( 'message' => 'شمارهٔ موبایل معتبر نیست. لطفاً شماره را به صورت ۰۹xxxxxxxxx وارد کنید.' ), 400 );
		}

		$ip_hash = md5( self::client_ip() );
		$vcount  = (int) get_transient( 'nk_ip_otp_vip_' . $ip_hash );
		if ( $vcount >= self::VERIFY_IP_15MIN_LIMIT ) {
			wp_send_json_error( array( 'message' => 'تعداد درخواست‌های تأیید کد از حد مجاز بیشتر شده است. لطفاً کمی بعد دوباره تلاش کنید.' ), 429 );
		}
		set_transient( 'nk_ip_otp_vip_' . $ip_hash, $vcount + 1, 15 * MINUTE_IN_SECONDS );

		if ( ! preg_match( '/^\d{6}$/', $code ) ) {
			wp_send_json_error( array( 'message' => 'کد تأیید باید ۶ رقم باشد. لطفاً کد پیامک‌شده را کامل وارد کنید.' ), 422 );
		}

		if ( get_transient( 'nk_ip_otp_lock_' . $phone ) ) {
			wp_send_json_error( array( 'message' => 'به دلیل تلاش‌های ناموفق متعدد، امکان تأیید این کد وجود ندارد. لطفاً پس از چند دقیقه کد جدید دریافت کنید.' ), 429 );
		}

		$data = get_transient( 'nk_ip_otp_' . $phone );
		if ( ! is_array( $data ) || empty( $data['hash'] ) || (int) ( $data['expires'] ?? 0 ) < time() ) {
			delete_transient( 'nk_ip_otp_' . $phone );
			wp_send_json_error( array( 'message' => 'کد تأیید منقضی شده یا ارسال نشده است. لطفاً کد جدید دریافت کنید.', 'state' => 'expired' ), 422 );
		}

		$hash = hash_hmac( 'sha256', $code, self::token_secret() . '|code' );
		if ( ! hash_equals( (string) $data['hash'], $hash ) ) {
			$data['attempts'] = (int) ( $data['attempts'] ?? 0 ) + 1;
			$remaining_ttl    = max( 1, (int) $data['expires'] - time() );

			if ( $data['attempts'] >= self::OTP_MAX_ATTEMPTS ) {
				delete_transient( 'nk_ip_otp_' . $phone );
				delete_transient( 'nk_ip_otp_cd_' . $phone );
				set_transient( 'nk_ip_otp_lock_' . $phone, 1, 10 * MINUTE_IN_SECONDS );
				wp_send_json_error( array( 'message' => 'تعداد تلاش‌های ناموفق بیش از حد مجاز است. لطفاً پس از چند دقیقه کد جدید دریافت کنید.', 'state' => 'locked' ), 429 );
			}

			set_transient( 'nk_ip_otp_' . $phone, $data, $remaining_ttl );
			wp_send_json_error(
				array(
					'message'   => sprintf( 'کد تأیید نادرست است. %s تلاش دیگر باقی مانده است.', self::fa_digits( self::OTP_MAX_ATTEMPTS - $data['attempts'] ) ),
					'attempts'  => $data['attempts'],
					'remaining' => self::OTP_MAX_ATTEMPTS - $data['attempts'],
				),
				422
			);
		}

		delete_transient( 'nk_ip_otp_' . $phone );
		delete_transient( 'nk_ip_otp_cd_' . $phone );
		delete_transient( 'nk_ip_otp_lock_' . $phone );

		wp_send_json_success(
			array(
				'message'    => 'شمارهٔ موبایل با موفقیت تأیید شد.',
				'token'      => self::issue_token( $phone ),
				'phone'      => $phone,
				'expires_in' => self::TOKEN_TTL,
			)
		);
	}

	private static function ajax_setup() {
		if ( ! isset( $_SERVER['REQUEST_METHOD'] ) || strtoupper( (string) $_SERVER['REQUEST_METHOD'] ) !== 'POST' ) {
			wp_send_json_error( array( 'message' => 'درخواست نامعتبر است.' ), 405 );
		}
		nocache_headers();
	}

	/* ---------------------------------------------------------------------
	 * Token / phone helpers
	 * ------------------------------------------------------------------ */

	private static function token_secret() {
		return wp_salt( 'auth' ) . '|nk_ip_otp_token_v1';
	}

	private static function b64url_encode( $data ) {
		return rtrim( strtr( base64_encode( $data ), '+/', '-_' ), '=' );
	}

	private static function b64url_decode( $data ) {
		$remainder = strlen( $data ) % 4;
		if ( $remainder ) {
			$data .= str_repeat( '=', 4 - $remainder );
		}
		return base64_decode( strtr( $data, '-_', '+/' ), true );
	}

	private static function issue_token( $phone ) {
		$payload = array(
			'p'   => $phone,
			'iat' => time(),
			'exp' => time() + self::TOKEN_TTL,
			'jti' => wp_generate_password( 12, false, false ),
		);
		$encoded = self::b64url_encode( wp_json_encode( $payload ) );
		$sig     = self::b64url_encode( hash_hmac( 'sha256', $encoded, self::token_secret(), true ) );
		return $encoded . '.' . $sig;
	}

	public static function verify_token( $token, $phone ) {
		$token = trim( (string) $token );
		$phone = (string) $phone;

		if ( $token === '' || $phone === '' || substr_count( $token, '.' ) !== 1 ) {
			return false;
		}

		list( $encoded, $sig ) = explode( '.', $token, 2 );
		$expected              = self::b64url_encode( hash_hmac( 'sha256', $encoded, self::token_secret(), true ) );

		if ( ! hash_equals( $expected, $sig ) ) {
			return false;
		}

		$json    = self::b64url_decode( $encoded );
		$payload = $json !== false ? json_decode( $json, true ) : null;

		if ( ! is_array( $payload ) || empty( $payload['p'] ) || empty( $payload['exp'] ) ) {
			return false;
		}

		if ( (int) $payload['exp'] < time() ) {
			return false;
		}

		return hash_equals( (string) $payload['p'], $phone );
	}

	public static function normalize_digits( $value ) {
		$value = (string) $value;
		return strtr(
			$value,
			array(
				'۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4',
				'۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9',
				'٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4',
				'٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9',
			)
		);
	}

	public static function normalize_phone( $raw ) {
		$phone = self::normalize_digits( $raw );
		$phone = preg_replace( '/[\s\-\(\)\.]+/u', '', $phone );

		if ( strpos( $phone, '+98' ) === 0 ) {
			$phone = '0' . substr( $phone, 3 );
		} elseif ( strpos( $phone, '0098' ) === 0 ) {
			$phone = '0' . substr( $phone, 4 );
		} elseif ( preg_match( '/^989\d{9}$/', $phone ) ) {
			$phone = '0' . substr( $phone, 2 );
		}

		if ( ! preg_match( '/^09\d{9}$/', $phone ) ) {
			return '';
		}

		return $phone;
	}

	public static function normalize_landline( $raw ) {
		$phone = preg_replace( '/\D+/', '', self::normalize_digits( $raw ) );

		if ( strpos( $phone, '0098' ) === 0 ) {
			$phone = '0' . substr( $phone, 4 );
		} elseif ( strpos( $phone, '98' ) === 0 && strlen( $phone ) >= 12 ) {
			$phone = '0' . substr( $phone, 2 );
		} elseif ( strlen( $phone ) === 10 && $phone[0] === '9' ) {
			$phone = '0' . $phone;
		}

		if ( ! preg_match( '/^0\d{9,10}$/', $phone ) ) {
			return '';
		}

		return $phone;
	}

	public static function fa_digits( $value ) {
		return strtr(
			(string) $value,
			array(
				'0' => '۰', '1' => '۱', '2' => '۲', '3' => '۳', '4' => '۴',
				'5' => '۵', '6' => '۶', '7' => '۷', '8' => '۸', '9' => '۹',
			)
		);
	}

	private static function mask_phone( $phone ) {
		$phone = (string) $phone;
		if ( strlen( $phone ) < 7 ) {
			return '***';
		}
		return substr( $phone, 0, 4 ) . '***' . substr( $phone, -3 );
	}

	private static function client_ip() {
		$ip = isset( $_SERVER['REMOTE_ADDR'] ) ? (string) $_SERVER['REMOTE_ADDR'] : '';
		return filter_var( $ip, FILTER_VALIDATE_IP ) ? $ip : '0.0.0.0';
	}

	public static function national_id_is_valid( $code ) {
		$code = preg_replace( '/\D+/', '', self::normalize_digits( $code ) );

		if ( ! preg_match( '/^\d{10}$/', $code ) || preg_match( '/^(\d)\1{9}$/', $code ) ) {
			return false;
		}

		$sum = 0;
		for ( $i = 0; $i < 9; $i++ ) {
			$sum += ( (int) $code[ $i ] ) * ( 10 - $i );
		}

		$remainder = $sum % 11;
		$check     = (int) $code[9];

		return $remainder < 2 ? ( $check === $remainder ) : ( $check === 11 - $remainder );
	}

	/* ---------------------------------------------------------------------
	 * Gravity Forms validation
	 * ------------------------------------------------------------------ */

	public static function validate_name( $result, $value, $form, $field ) {
		$name = trim( wp_strip_all_tags( (string) $value ) );

		if ( $name === '' || mb_strlen( $name ) < 3 || ! preg_match( '/\p{L}/u', $name ) ) {
			return array(
				'is_valid' => false,
				'message'  => 'لطفاً نام و نام خانوادگی را کامل وارد کنید.',
			);
		}

		return array( 'is_valid' => true, 'message' => '' );
	}

	private static function scalar_value( $value ) {
		if ( is_scalar( $value ) ) {
			return (string) $value;
		}
		if ( is_array( $value ) ) {
			foreach ( $value as $item ) {
				if ( is_scalar( $item ) && (string) $item !== '' ) {
					return (string) $item;
				}
			}
		}
		return '';
	}

	public static function validate_landline( $result, $value, $form, $field ) {
		$phone = self::normalize_landline( self::scalar_value( $value ) );

		if ( $phone === '' ) {
			return array(
				'is_valid' => false,
				'message'  => 'شمارهٔ تلفن معتبر نیست. لطفاً شماره را با پیش‌شمارهٔ شهر وارد کنید (مثلاً ۰۲۱۱۲۳۴۵۶۷۸).',
			);
		}

		return array( 'is_valid' => true, 'message' => '' );
	}

	public static function validate_mobile( $result, $value, $form, $field ) {
		$phone = self::normalize_phone( self::scalar_value( $value ) );

		if ( $phone === '' ) {
			return array(
				'is_valid' => false,
				'message'  => 'شمارهٔ موبایل معتبر نیست. لطفاً شماره را به صورت ۰۹xxxxxxxxx وارد کنید.',
			);
		}

		$token = isset( $_POST['input_' . self::TOKEN_FIELD_ID] ) ? sanitize_text_field( wp_unslash( $_POST['input_' . self::TOKEN_FIELD_ID] ) ) : '';
		if ( $token === '' || ! self::verify_token( $token, $phone ) ) {
			return array(
				'is_valid' => false,
				'message'  => 'برای ادامه، ابتدا شمارهٔ موبایل خود را با کد تأیید پیامکی تأیید کنید.',
			);
		}

		return array( 'is_valid' => true, 'message' => '' );
	}

	public static function validate_national_id( $result, $value, $form, $field ) {
		if ( ! self::national_id_is_valid( self::scalar_value( $value ) ) ) {
			return array(
				'is_valid' => false,
				'message'  => 'کد ملی واردشده معتبر نیست. لطفاً کد ملی ۱۰ رقمی را درست وارد کنید.',
			);
		}

		return array( 'is_valid' => true, 'message' => '' );
	}

	public static function validate_otp_code( $result, $value, $form, $field ) {
		$code = preg_replace( '/\D+/', '', self::normalize_digits( self::scalar_value( $value ) ) );

		// The code proves nothing on its own: the signed token in field 46 is the real
		// gate. An empty code is therefore accepted; only a malformed non-empty code fails.
		if ( $code === '' ) {
			return array( 'is_valid' => true, 'message' => '' );
		}

		if ( ! preg_match( '/^\d{6}$/', $code ) ) {
			return array(
				'is_valid' => false,
				'message'  => 'کد تأیید باید ۶ رقم باشد. لطفاً کد پیامک‌شده را کامل وارد کنید.',
			);
		}

		return array( 'is_valid' => true, 'message' => '' );
	}

	/**
	 * Form-level guard: every page navigation / final submission must carry a valid
	 * token bound to the submitted mobile number.
	 */
	public static function validate_form( $validation_result ) {
		if ( ! is_array( $validation_result ) || empty( $validation_result['form'] ) ) {
			return $validation_result;
		}

		$phone_raw = isset( $_POST['input_18'] ) ? wp_unslash( $_POST['input_18'] ) : '';
		$phone     = self::normalize_phone( $phone_raw );
		$token     = isset( $_POST['input_' . self::TOKEN_FIELD_ID] ) ? sanitize_text_field( wp_unslash( $_POST['input_' . self::TOKEN_FIELD_ID] ) ) : '';

		if ( $phone !== '' && self::verify_token( $token, $phone ) ) {
			return $validation_result;
		}

		$form     = $validation_result['form'];
		$fields   = isset( $form['fields'] ) && is_array( $form['fields'] ) ? $form['fields'] : array();
		$phone_id = null;

		foreach ( $fields as $index => $field ) {
			$fid = (int) self::fget( $field, 'id' );
			if ( 18 === $fid ) {
				$phone_id = $fid;
				if ( is_object( $field ) ) {
					$field->failed_validation  = true;
					$field->validation_message = 'برای ادامه، ابتدا شمارهٔ موبایل خود را با کد تأیید پیامکی تأیید کنید.';
				} else {
					$field['failed_validation']  = true;
					$field['validation_message'] = 'برای ادامه، ابتدا شمارهٔ موبایل خود را با کد تأیید پیامکی تأیید کنید.';
				}
				$fields[ $index ] = $field;
			}
		}

		$form['fields']                  = $fields;
		$validation_result['form']       = $form;
		$validation_result['is_valid']   = false;
		if ( $phone_id && empty( $validation_result['failed_validation_page'] ) ) {
			$validation_result['failed_validation_page'] = 1;
		}

		return $validation_result;
	}

	/**
	 * Normalise values after validation and before the entry is stored.
	 * The OTP code and verification token are never persisted in the entry.
	 */
	public static function before_submission( $form ) {
		if ( isset( $_POST['input_18'] ) ) {
			$phone = self::normalize_phone( wp_unslash( $_POST['input_18'] ) );
			if ( $phone !== '' ) {
				$_POST['input_18'] = $phone;
			}
		}

		if ( isset( $_POST['input_13'] ) ) {
			$landline = self::normalize_landline( wp_unslash( $_POST['input_13'] ) );
			if ( $landline !== '' ) {
				$_POST['input_13'] = $landline;
			}
		}

		if ( isset( $_POST['input_19'] ) ) {
			$nid = preg_replace( '/\D+/', '', self::normalize_digits( wp_unslash( $_POST['input_19'] ) ) );
			if ( $nid !== '' ) {
				$_POST['input_19'] = $nid;
			}
		}

		if ( isset( $_POST['input_7'] ) ) {
			$_POST['input_7'] = trim( wp_strip_all_tags( wp_unslash( $_POST['input_7'] ) ) );
		}

		if ( isset( $_POST['input_5'] ) ) {
			$_POST['input_5'] = trim( sanitize_text_field( wp_unslash( $_POST['input_5'] ) ) );
		}

		if ( isset( $_POST['input_28'] ) ) {
			$_POST['input_28'] = trim( preg_replace( '/\D+/', '', self::normalize_digits( wp_unslash( $_POST['input_28'] ) ) ) );
		}

		// Never persist the OTP code or the signed verification token.
		unset( $_POST['input_' . self::OTP_FIELD_ID], $_POST['input_' . self::TOKEN_FIELD_ID] );
	}

	/* ---------------------------------------------------------------------
	 * SMS.ir
	 * ------------------------------------------------------------------ */

	private static function sms_api_key() {
		$settings = get_option( 'smsir_settings' );
		if ( is_array( $settings ) ) {
			if ( ! empty( $settings['settings']['api_key'] ) ) {
				return trim( (string) $settings['settings']['api_key'] );
			}
			if ( ! empty( $settings['api_key'] ) ) {
				return trim( (string) $settings['api_key'] );
			}
		}
		return '';
	}

	private static function send_otp_sms( $phone, $code ) {
		$api_key = self::sms_api_key();
		if ( $api_key === '' ) {
			return array( 'ok' => false, 'error' => 'missing_api_key', 'message' => 'کلید API پیامک تنظیم نشده است.' );
		}

		$response = wp_remote_post(
			'https://api.sms.ir/v1/send/verify',
			array(
				'timeout' => 15,
				'headers' => array(
					'X-API-KEY'    => $api_key,
					'Content-Type' => 'application/json',
					'Accept'       => 'application/json',
				),
				'body'    => wp_json_encode(
					array(
						'mobile'     => $phone,
						'templateId' => self::OTP_TEMPLATE_ID,
						'parameters' => array(
							array(
								'name'  => self::OTP_TEMPLATE_PARAM,
								'value' => $code,
							),
						),
					),
					JSON_UNESCAPED_UNICODE
				),
			)
		);

		if ( is_wp_error( $response ) ) {
			return array( 'ok' => false, 'http' => 0, 'error' => $response->get_error_message(), 'message' => $response->get_error_message() );
		}

		$http = (int) wp_remote_retrieve_response_code( $response );
		$body = json_decode( wp_remote_retrieve_body( $response ), true );
		$ok   = is_array( $body ) && isset( $body['status'] ) && 1 === (int) $body['status'];

		return array(
			'ok'      => $ok,
			'http'    => $http,
			'status'  => is_array( $body ) && isset( $body['status'] ) ? (int) $body['status'] : null,
			'message' => is_array( $body ) && isset( $body['message'] ) ? sanitize_text_field( (string) $body['message'] ) : '',
		);
	}

	private static function log_sms( $type, $phone, $ok, $result ) {
		$log = get_option( 'nk_ip_sms_log', array() );
		if ( ! is_array( $log ) ) {
			$log = array();
		}

		$message = '';
		if ( isset( $result['message'] ) ) {
			$message = (string) $result['message'];
		} elseif ( isset( $result['error'] ) ) {
			$message = (string) $result['error'];
		}

		$log[] = array(
			'time'    => current_time( 'mysql' ),
			'type'    => sanitize_key( $type ),
			'phone'   => self::mask_phone( $phone ),
			'ok'      => (bool) $ok,
			'http'    => isset( $result['http'] ) ? (int) $result['http'] : 0,
			'status'  => isset( $result['status'] ) ? $result['status'] : null,
			'message' => mb_substr( sanitize_text_field( $message ), 0, 180 ),
		);

		$log = array_slice( $log, -30 );
		update_option( 'nk_ip_sms_log', $log, false );
	}
}

NK_IP_Static::init();
