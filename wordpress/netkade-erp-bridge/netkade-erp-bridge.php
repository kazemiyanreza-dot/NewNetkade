<?php
/**
 * Plugin Name: Netkade ERP Bridge
 * Description: پل سبک و بدون بار اضافه برای ارسال سفارش‌های گرویتی‌فرم (Gravity Forms) به ERP نتکده. ارسال وب‌هوک امضاشده (HMAC) پس از ثبت فرم و پرداخت موفق، همگام‌سازی درخواستی (Pull) با تأیید (Ack)، تلاش مجدد با WP-Cron و پاک‌سازی خودکار اطلاعات شخصی پس از مهلت تعیین‌شده و پس از تأیید ERP.
 * Version: 1.0.3
 * Author: Netkade
 * Text Domain: netkade-erp-bridge
 * Requires PHP: 8.0
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class NK_ERP_Bridge {

	const VERSION        = '1.0.2';
	const OPTION         = 'nk_erp_bridge_settings';
	const STATUS_OPTION  = 'nk_erp_bridge_status';
	const DB_VERSION     = 'nk_erp_bridge_db_version';
	const CRON_PUSH      = 'nk_erp_bridge_push_cron';
	const CRON_CLEANUP   = 'nk_erp_bridge_cleanup_cron';
	const SCHEDULE       = 'nk_erp_five_minutes';
	const LOCK_TRANSIENT = 'nk_erp_bridge_push_lock';
	const MAX_PUSH_FAIL_SKIP = 1000;

	/** @var bool Whether the shutdown push handler was registered for this request. */
	private static $shutdown_registered = false;

	/* ---------------------------------------------------------------------
	 * Bootstrap & lifecycle
	 * ------------------------------------------------------------------ */

	public static function init() {
		// These hooks only fire on Gravity Forms submissions; normal page views run no plugin code or queries.
		add_action( 'gform_after_submission', array( __CLASS__, 'on_after_submission' ), 10, 2 );
		add_filter( 'gform_post_payment_status', array( __CLASS__, 'on_payment_status' ), 10, 8 );

		// WP-Cron retry / cleanup.
		add_filter( 'cron_schedules', array( __CLASS__, 'cron_schedules' ) );
		add_action( self::CRON_PUSH, array( __CLASS__, 'cron_push' ) );
		add_action( self::CRON_CLEANUP, array( __CLASS__, 'cron_cleanup' ) );

		// Signed pull/ack/ping endpoints (only called on demand by the ERP).
		add_action( 'rest_api_init', array( __CLASS__, 'register_rest_routes' ) );

		// WP-admin settings (admin requests only).
		add_action( 'admin_menu', array( __CLASS__, 'admin_menu' ) );
		add_action( 'admin_init', array( __CLASS__, 'admin_init' ) );
		add_action( 'admin_post_nk_erp_bridge_push_now', array( __CLASS__, 'handle_push_now' ) );
	}

	public static function activate() {
		self::create_table();
		$existing = get_option( self::OPTION, null );
		if ( ! is_array( $existing ) ) {
			update_option( self::OPTION, self::defaults(), false );
		}
		update_option( self::DB_VERSION, self::VERSION, false );
		self::schedule_events();
	}

	public static function deactivate() {
		wp_clear_scheduled_hook( self::CRON_PUSH );
		wp_clear_scheduled_hook( self::CRON_CLEANUP );
		delete_transient( self::LOCK_TRANSIENT );
	}

	public static function cron_schedules( $schedules ) {
		if ( ! isset( $schedules[ self::SCHEDULE ] ) ) {
			$schedules[ self::SCHEDULE ] = array(
				'interval' => 300,
				'display'  => 'هر ۵ دقیقه (پل نتکده ERP)',
			);
		}
		return $schedules;
	}

	private static function schedule_events() {
		if ( ! wp_next_scheduled( self::CRON_PUSH ) ) {
			wp_schedule_event( time() + 120, self::SCHEDULE, self::CRON_PUSH );
		}
		if ( ! wp_next_scheduled( self::CRON_CLEANUP ) ) {
			wp_schedule_event( time() + 3600, 'daily', self::CRON_CLEANUP );
		}
	}

	private static function maybe_upgrade() {
		if ( get_option( self::DB_VERSION ) !== self::VERSION ) {
			self::create_table();
			if ( ! is_array( get_option( self::OPTION, null ) ) ) {
				update_option( self::OPTION, self::defaults(), false );
			}
			update_option( self::DB_VERSION, self::VERSION, false );
			self::schedule_events();
			return;
		}
		if ( ! wp_next_scheduled( self::CRON_CLEANUP ) || ! wp_next_scheduled( self::CRON_PUSH ) ) {
			self::schedule_events();
		}
	}

	private static function table() {
		global $wpdb;
		return $wpdb->prefix . 'nk_erp_queue';
	}

	private static function create_table() {
		global $wpdb;
		$table   = self::table();
		$charset = $wpdb->get_charset_collate();
		require_once ABSPATH . 'wp-admin/includes/upgrade.php';
		$sql = "CREATE TABLE {$table} (
			id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
			form_id int(10) unsigned NOT NULL,
			entry_id bigint(20) unsigned NOT NULL,
			event varchar(20) NOT NULL DEFAULT 'submitted',
			payload longtext NOT NULL,
			status varchar(20) NOT NULL DEFAULT 'pending',
			attempts smallint(5) unsigned NOT NULL DEFAULT 0,
			last_error varchar(500) NULL,
			created_at datetime NOT NULL,
			updated_at datetime NOT NULL,
			acked_at datetime NULL,
			PRIMARY KEY  (id),
			KEY status_id (status,id),
			KEY entry_lookup (form_id,entry_id,status)
		) {$charset};";
		dbDelta( $sql );
	}

	/* ---------------------------------------------------------------------
	 * Settings
	 * ------------------------------------------------------------------ */

	private static function defaults() {
		return array(
			'enabled'           => 1,
			'erp_url'           => 'https://app-netkadeh.apps.teh11.abrhapaas.com',
			'secret'            => '',
			'form_ids'          => '',
			'payment_form_ids'  => '46',
			'retention_days'    => 7,
			'cleanup_mode'      => 'anonymize',
		);
	}

	private static function get_settings() {
		$saved = get_option( self::OPTION, array() );
		if ( ! is_array( $saved ) ) {
			$saved = array();
		}
		$s = array_merge( self::defaults(), $saved );
		$s['enabled']          = empty( $s['enabled'] ) ? 0 : 1;
		$s['erp_url']          = rtrim( trim( (string) $s['erp_url'] ), '/' );
		$s['secret']           = trim( (string) $s['secret'] );
		$s['form_ids']         = trim( (string) $s['form_ids'] );
		$s['payment_form_ids'] = trim( (string) $s['payment_form_ids'] );
		$s['retention_days']   = max( 1, min( 365, (int) $s['retention_days'] ) );
		$s['cleanup_mode']     = ( 'delete' === $s['cleanup_mode'] ) ? 'delete' : 'anonymize';
		return $s;
	}

	private static function parse_id_list( $raw ) {
		$raw = strtr(
			(string) $raw,
			array(
				'۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4',
				'۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9',
			)
		);
		$parts = preg_split( '/[^0-9]+/', $raw );
		$ids   = array();
		if ( is_array( $parts ) ) {
			foreach ( $parts as $p ) {
				$n = (int) $p;
				if ( $n > 0 ) {
					$ids[ $n ] = $n;
				}
			}
		}
		return array_values( $ids );
	}

	private static function form_allowed( $form_id, $settings ) {
		$allow = self::parse_id_list( $settings['form_ids'] );
		if ( empty( $allow ) ) {
			return true;
		}
		return in_array( (int) $form_id, $allow, true );
	}

	private static function get_status() {
		$status = get_option( self::STATUS_OPTION, array() );
		if ( ! is_array( $status ) ) {
			$status = array();
		}
		return array_merge(
			array(
				'last_push_at'       => '',
				'last_sent'          => 0,
				'last_failed'        => 0,
				'last_error'         => '',
				'last_cleanup_at'    => '',
				'last_cleanup_count' => 0,
				'last_cleanup_error' => '',
			),
			$status
		);
	}

	private static function update_status( $patch ) {
		$status = array_merge( self::get_status(), is_array( $patch ) ? $patch : array() );
		update_option( self::STATUS_OPTION, $status, false );
	}

	/* ---------------------------------------------------------------------
	 * Gravity Forms hooks (zero work on normal page views)
	 * ------------------------------------------------------------------ */

	public static function on_after_submission( $entry, $form ) {
		try {
			if ( ! is_array( $entry ) || ! is_array( $form ) ) {
				return;
			}
			$form_id  = (int) self::rgar( $entry, 'form_id' );
			$entry_id = (int) self::rgar( $entry, 'id' );
			if ( $form_id <= 0 || $entry_id <= 0 ) {
				return;
			}
			$settings = self::get_settings();
			if ( empty( $settings['enabled'] ) || '' === $settings['secret'] || '' === $settings['erp_url'] ) {
				return;
			}
			if ( ! self::form_allowed( $form_id, $settings ) ) {
				return;
			}
			$status = self::normalize_payment_status( self::rgar( $entry, 'payment_status' ) );
			if ( 'paid' !== $status && 'refunded' !== $status ) {
				// Unpaid submissions are tracked only for forms that have online payment (prevents SMS follow-up spam on non-payment forms).
				$payment_forms = self::parse_id_list( $settings['payment_form_ids'] );
				if ( ! empty( $payment_forms ) && ! in_array( $form_id, $payment_forms, true ) ) {
					return;
				}
			}
			self::enqueue_event( $form, $entry, 'submitted', array() );
		} catch ( Throwable $e ) {
			// Never break the form submission / payment flow.
			error_log( '[netkade-erp-bridge] after_submission error: ' . $e->getMessage() );
		}
	}

	public static function on_payment_status( $config, $entry, $status, $transaction_id = '', $amount = '', $total = '', $subtotal = '', $note = '' ) {
		try {
			if ( ! is_array( $entry ) ) {
				return $config;
			}
			$entry_id = (int) self::rgar( $entry, 'id' );
			$form_id  = (int) self::rgar( $entry, 'form_id' );
			if ( $entry_id <= 0 || $form_id <= 0 ) {
				return $config;
			}
			$settings = self::get_settings();
			if ( empty( $settings['enabled'] ) || '' === $settings['secret'] || '' === $settings['erp_url'] ) {
				return $config;
			}
			if ( ! self::form_allowed( $form_id, $settings ) ) {
				return $config;
			}
			$normalized = self::normalize_payment_status( $status );
			if ( 'paid' !== $normalized && 'refunded' !== $normalized ) {
				return $config;
			}

			// Refresh the entry so field values are complete even if the payment gateway passed a partial entry.
			if ( class_exists( 'GFAPI' ) ) {
				$fresh = GFAPI::get_entry( $entry_id );
				if ( ! is_wp_error( $fresh ) && is_array( $fresh ) ) {
					$entry = array_merge( $entry, $fresh );
				}
			}
			$form = null;
			if ( class_exists( 'GFAPI' ) ) {
				$fetched = GFAPI::get_form( $form_id );
				if ( ! is_wp_error( $fetched ) && is_array( $fetched ) ) {
					$form = $fetched;
				}
			}
			if ( ! is_array( $form ) ) {
				$form = array( 'title' => '', 'fields' => array() );
			}

			$extra = array(
				'gateway_status' => (string) $status,
				'transaction_id' => '' !== (string) $transaction_id ? (string) $transaction_id : (string) self::rgar( $entry, 'transaction_id' ),
				'amount'         => $amount,
			);
			self::enqueue_event( $form, $entry, 'payment_status', $extra );
		} catch ( Throwable $e ) {
			error_log( '[netkade-erp-bridge] payment_status error: ' . $e->getMessage() );
		}
		return $config;
	}

	private static function normalize_payment_status( $raw ) {
		$s = strtolower( trim( (string) $raw ) );
		if ( in_array( $s, array( 'paid', 'completed', 'complete', 'approved', 'captured', 'settled' ), true ) ) {
			return 'paid';
		}
		if ( in_array( $s, array( 'refunded', 'refund', 'partially_refunded', 'reversed' ), true ) ) {
			return 'refunded';
		}
		return 'unpaid';
	}

	/* ---------------------------------------------------------------------
	 * Build payload & enqueue
	 * ------------------------------------------------------------------ */

	private static function rgar( $array, $key ) {
		if ( ! is_array( $array ) ) {
			return '';
		}
		return isset( $array[ $key ] ) ? $array[ $key ] : '';
	}

	private static function field_prop( $field, $prop, $default = '' ) {
		if ( is_object( $field ) ) {
			return isset( $field->$prop ) ? $field->$prop : $default;
		}
		if ( is_array( $field ) ) {
			return isset( $field[ $prop ] ) ? $field[ $prop ] : $default;
		}
		return $default;
	}

	private static function substr_safe( $value, $start, $length ) {
		$value = (string) $value;
		if ( function_exists( 'mb_substr' ) ) {
			return mb_substr( $value, $start, $length, 'UTF-8' );
		}
		return substr( $value, $start, $length );
	}

	private static function stringify_value( $value ) {
		if ( is_array( $value ) ) {
			$parts = array();
			foreach ( $value as $v ) {
				$s = self::stringify_value( $v );
				if ( '' !== $s ) {
					$parts[] = $s;
				}
			}
			return implode( ', ', $parts );
		}
		if ( is_object( $value ) ) {
			return '';
		}
		return trim( (string) $value );
	}

	private static function clean_field_value( $value ) {
		$s = self::stringify_value( $value );
		if ( '' === $s ) {
			return '';
		}
		$s = wp_strip_all_tags( $s );
		return self::substr_safe( trim( $s ), 0, 2000 );
	}

	private static function site_host() {
		$host = (string) wp_parse_url( home_url(), PHP_URL_HOST );
		return strtolower( preg_replace( '/^www\./i', '', $host ) );
	}

	private static function to_iso( $mysql_date, $assume_utc = false ) {
		$value = trim( (string) $mysql_date );
		if ( '' === $value ) {
			return null;
		}
		try {
			// Gravity Forms stores `date_created` in UTC; `current_time('mysql')` is already local.
			$tz = $assume_utc ? new DateTimeZone( 'UTC' ) : wp_timezone();
			$dt = new DateTime( $value, $tz );
			return $dt->format( 'c' );
		} catch ( Exception $e ) {
			return null;
		}
	}

	/**
	 * Raw submitted values keyed by real Gravity Forms field/input id.
	 * Some site plugins re-index the saved entry (so `$entry` keys become positional 0..N); the raw
	 * `$_POST` still uses the real ids (`input_{form_id}_{field_id}`), so we prefer it when present.
	 */
	private static function posted_values( $form_id ) {
		$out = array();
		if ( empty( $_POST ) || ! is_array( $_POST ) ) {
			return $out;
		}
		$prefix = 'input_' . (int) $form_id . '_';
		foreach ( $_POST as $key => $value ) {
			$key = (string) $key;
			if ( 0 !== strpos( $key, $prefix ) ) {
				continue;
			}
			$id = substr( $key, strlen( $prefix ) );
			if ( ! preg_match( '/^\d+(\.\d+)?$/', $id ) ) {
				continue;
			}
			$out[ $id ] = $value;
		}
		return $out;
	}

	private static function collect_field( $field, $entry, $posted, &$fields, &$meta ) {
		$get = static function ( $key ) use ( $entry, $posted ) {
			if ( is_array( $posted ) && array_key_exists( $key, $posted ) ) {
				return $posted[ $key ];
			}
			return self::rgar( $entry, $key );
		};
		$type = sanitize_key( (string) self::field_prop( $field, 'type', 'text' ) );
		$skip = array( 'html', 'section', 'page', 'captcha', 'hcaptcha', 'turnstile', 'recaptcha', 'password' );
		if ( in_array( $type, $skip, true ) ) {
			return;
		}
		$field_id = (string) self::field_prop( $field, 'id', '' );
		if ( '' === $field_id ) {
			return;
		}
		$label = sanitize_text_field( wp_strip_all_tags( (string) self::field_prop( $field, 'label', '' ) ) );
		$inputs = self::field_prop( $field, 'inputs', array() );
		$added  = false;
		if ( is_array( $inputs ) && ! empty( $inputs ) ) {
			foreach ( $inputs as $input ) {
				$input_id = is_array( $input ) && isset( $input['id'] ) ? (string) $input['id'] : '';
				if ( '' === $input_id ) {
					continue;
				}
				$input_label = '';
				if ( is_array( $input ) && ! empty( $input['label'] ) ) {
					$input_label = sanitize_text_field( wp_strip_all_tags( (string) $input['label'] ) );
				}
				$meta[] = array(
					'id'    => $input_id,
					'label' => '' !== $input_label ? $input_label : ( '' !== $label ? $label : $input_id ),
					'type'  => $type,
				);
				$val = self::clean_field_value( $get( $input_id ) );
				if ( '' !== $val ) {
					$fields[ $input_id ] = $val;
				}
				$added = true;
			}
		}
		// Simple fields and compound fields that store a combined value under the field ID.
		$val = self::clean_field_value( $get( $field_id ) );
		if ( '' !== $val || ! $added ) {
			$exists = false;
			foreach ( $meta as $m ) {
				if ( isset( $m['id'] ) && (string) $m['id'] === $field_id ) {
					$exists = true;
					break;
				}
			}
			if ( ! $exists ) {
				$meta[] = array(
					'id'    => $field_id,
					'label' => '' !== $label ? $label : $field_id,
					'type'  => $type,
				);
			}
			if ( '' !== $val ) {
				$fields[ $field_id ] = $val;
			}
		}
	}

	private static function build_item( $form, $entry, $event, $extra ) {
		$form_id    = (int) self::rgar( $entry, 'form_id' );
		$entry_id   = (int) self::rgar( $entry, 'id' );
		$form_title = isset( $form['title'] ) ? sanitize_text_field( wp_strip_all_tags( (string) $form['title'] ) ) : '';

		$posted = self::posted_values( $form_id );
		$fields = array();
		$meta   = array();
		if ( ! empty( $form['fields'] ) && is_array( $form['fields'] ) ) {
			foreach ( $form['fields'] as $field ) {
				self::collect_field( $field, $entry, $posted, $fields, $meta );
			}
		}
		// Fallback only when the raw POST was unavailable (e.g. a payment/IPN callback): pull any
		// numeric field key present on the saved entry that the form object did not list. When the
		// raw POST is available we skip it, because plugins that re-index the entry produce junk keys.
		if ( empty( $posted ) ) {
			foreach ( $entry as $key => $value ) {
				$key = (string) $key;
				if ( preg_match( '/^\d+(\.\d+)?$/', $key ) && ! isset( $fields[ $key ] ) ) {
					$val = self::clean_field_value( $value );
					if ( '' !== $val ) {
						$fields[ $key ] = $val;
					}
				}
			}
		}
		ksort( $fields, SORT_NATURAL );

		$raw_gateway_status = isset( $extra['gateway_status'] ) && '' !== (string) $extra['gateway_status']
			? (string) $extra['gateway_status']
			: (string) self::rgar( $entry, 'payment_status' );
		$payment_status = self::normalize_payment_status( $raw_gateway_status );

		$amount = 0.0;
		if ( isset( $extra['amount'] ) && is_numeric( $extra['amount'] ) && (float) $extra['amount'] > 0 ) {
			$amount = (float) $extra['amount'];
		} elseif ( is_numeric( self::rgar( $entry, 'payment_amount' ) ) ) {
			$amount = (float) self::rgar( $entry, 'payment_amount' );
		}
		$currency = trim( (string) self::rgar( $entry, 'currency' ) );
		if ( '' === $currency ) {
			$currency = 'IRT';
		}
		$transaction_id = isset( $extra['transaction_id'] ) && '' !== (string) $extra['transaction_id']
			? (string) $extra['transaction_id']
			: (string) self::rgar( $entry, 'transaction_id' );
		$payment_method = (string) self::rgar( $entry, 'payment_method' );

		return array(
			'site'           => self::site_host(),
			'form_id'        => $form_id,
			'entry_id'       => $entry_id,
			'form_title'     => $form_title,
			'event'          => (string) $event,
			'payment_status' => $payment_status,
			'gateway_status' => self::substr_safe( $raw_gateway_status, 0, 60 ),
			'transaction_id' => self::substr_safe( trim( $transaction_id ), 0, 120 ),
			'payment_method' => self::substr_safe( trim( $payment_method ), 0, 60 ),
			'amount'         => $amount > 0 ? round( $amount, 2 ) : 0,
			'currency'       => self::substr_safe( $currency, 0, 10 ),
			'created_at'     => self::to_iso( self::rgar( $entry, 'date_created' ), true ),
			'updated_at'     => self::to_iso( current_time( 'mysql' ) ),
			'time_basis'     => 'local',
			'fields'         => (object) $fields,
			'field_meta'     => $meta,
		);
	}

	private static function enqueue_event( $form, $entry, $event, $extra ) {
		$settings = self::get_settings();
		if ( empty( $settings['enabled'] ) || '' === $settings['erp_url'] || '' === $settings['secret'] ) {
			return false;
		}
		$form_id  = (int) self::rgar( $entry, 'form_id' );
		$entry_id = (int) self::rgar( $entry, 'id' );
		if ( $form_id <= 0 || $entry_id <= 0 ) {
			return false;
		}
		$item = self::build_item( $form, $entry, $event, is_array( $extra ) ? $extra : array() );
		$json = wp_json_encode( $item, JSON_UNESCAPED_UNICODE );
		if ( ! is_string( $json ) || '' === $json ) {
			return false;
		}

		global $wpdb;
		$table = self::table();
		$now   = current_time( 'mysql' );
		$ok    = $wpdb->insert(
			$table,
			array(
				'form_id'    => $form_id,
				'entry_id'   => $entry_id,
				'event'      => substr( sanitize_key( $event ), 0, 20 ),
				'payload'    => $json,
				'status'     => 'pending',
				'attempts'   => 0,
				'created_at' => $now,
				'updated_at' => $now,
			),
			array( '%d', '%d', '%s', '%s', '%s', '%d', '%s', '%s' )
		);
		if ( ! $ok ) {
			error_log( '[netkade-erp-bridge] queue insert failed: ' . $wpdb->last_error );
			return false;
		}

		// Backup retry via WP-Cron (the recurring 5-minute event is already scheduled; this single event just makes the first retry quicker).
		$next = wp_next_scheduled( self::CRON_PUSH );
		if ( ! $next || ( $next - time() ) > 120 ) {
			wp_schedule_single_event( time() + 60, self::CRON_PUSH );
		}

		// Push right after the response is flushed (no extra frontend hook/asset and no delay for the visitor when finish_request is available).
		if ( ! self::$shutdown_registered ) {
			self::$shutdown_registered = true;
			add_action( 'shutdown', array( __CLASS__, 'shutdown_push' ), 999 );
		}
		return true;
	}

	public static function shutdown_push() {
		if ( function_exists( 'fastcgi_finish_request' ) ) {
			@fastcgi_finish_request();
		} elseif ( function_exists( 'litespeed_finish_request' ) ) {
			@litespeed_finish_request();
		}
		try {
			self::push_queue( 3 );
		} catch ( Throwable $e ) {
			error_log( '[netkade-erp-bridge] shutdown push error: ' . $e->getMessage() );
		}
	}

	/* ---------------------------------------------------------------------
	 * Push queue (WP -> ERP)
	 * ------------------------------------------------------------------ */

	public static function cron_push() {
		try {
			self::maybe_ensure_table();
			self::push_queue( 12 );
		} catch ( Throwable $e ) {
			error_log( '[netkade-erp-bridge] cron push error: ' . $e->getMessage() );
		}
	}

	private static function maybe_ensure_table() {
		global $wpdb;
		$table = self::table();
		$found = $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', $table ) );
		if ( $found !== $table ) {
			self::create_table();
		}
	}

	public static function push_queue( $limit = 10 ) {
		$settings = self::get_settings();
		if ( empty( $settings['enabled'] ) || '' === $settings['erp_url'] || '' === $settings['secret'] ) {
			return array( 'ok' => false, 'sent' => 0, 'failed' => 0, 'error' => 'پیکربندی پل ERP کامل نیست.' );
		}
		if ( get_transient( self::LOCK_TRANSIENT ) ) {
			return array( 'ok' => true, 'skipped' => true, 'sent' => 0, 'failed' => 0, 'error' => '' );
		}
		set_transient( self::LOCK_TRANSIENT, 1, 60 );

		global $wpdb;
		$table = self::table();
		$limit = max( 1, min( 50, (int) $limit ) );
		$sent  = 0;
		$failed = 0;
		$last_error = '';

		try {
			$rows = $wpdb->get_results(
				$wpdb->prepare(
					"SELECT id, payload, attempts FROM {$table} WHERE status = 'pending' AND attempts < %d ORDER BY attempts ASC, id ASC LIMIT %d",
					self::MAX_PUSH_FAIL_SKIP,
					$limit
				)
			);
			if ( is_array( $rows ) ) {
				foreach ( $rows as $row ) {
					$item = json_decode( (string) $row->payload, true );
					if ( ! is_array( $item ) ) {
						self::mark_row_failed( $row->id, 'ساختار دادهٔ صف نامعتبر است.' );
						$failed++;
						continue;
					}
					$result = self::push_item( $item );
					if ( ! empty( $result['ok'] ) ) {
						self::mark_row_acked( $row->id );
						$sent++;
					} else {
						$last_error = ! empty( $result['error'] ) ? (string) $result['error'] : 'خطای ارسال به ERP';
						self::mark_row_failed( $row->id, $last_error );
						$failed++;
						if ( ! empty( $result['transport'] ) ) {
							break; // ERP/network unavailable: stop hammering, cron will retry.
						}
					}
				}
			}
		} finally {
			delete_transient( self::LOCK_TRANSIENT );
		}

		self::update_status(
			array(
				'last_push_at' => current_time( 'mysql' ),
				'last_sent'    => $sent,
				'last_failed'  => $failed,
				'last_error'   => $last_error,
			)
		);
		return array( 'ok' => true, 'sent' => $sent, 'failed' => $failed, 'error' => $last_error );
	}

	private static function push_item( $item ) {
		$settings = self::get_settings();
		$body     = wp_json_encode( $item, JSON_UNESCAPED_UNICODE );
		if ( ! is_string( $body ) || '' === $body ) {
			return array( 'ok' => false, 'error' => 'خطا در تبدیل داده به JSON', 'transport' => false );
		}
		$ts  = (string) time();
		$sig = hash_hmac( 'sha256', $ts . '.' . $body, $settings['secret'] );
		$response = wp_remote_post(
			$settings['erp_url'] . '/api/bridge/wp/push',
			array(
				'timeout'     => 10,
				'redirection' => 0,
				'headers'     => array(
					'Content-Type'    => 'application/json; charset=utf-8',
					'X-NK-Timestamp'  => $ts,
					'X-NK-Signature'  => $sig,
					'User-Agent'      => 'NetkadeWPBridge/' . self::VERSION,
				),
				'body'        => $body,
				'data_format' => 'body',
			)
		);
		if ( is_wp_error( $response ) ) {
			return array( 'ok' => false, 'error' => 'خطای ارتباط با ERP: ' . $response->get_error_message(), 'transport' => true );
		}
		$http = (int) wp_remote_retrieve_response_code( $response );
		$data = json_decode( wp_remote_retrieve_body( $response ), true );
		if ( 200 !== $http ) {
			$msg = ( is_array( $data ) && ! empty( $data['error'] ) ) ? (string) $data['error'] : ( 'پاسخ نامعتبر از ERP (HTTP ' . $http . ')' );
			return array(
				'ok'        => false,
				'error'     => $msg,
				'transport' => in_array( $http, array( 0, 429, 500, 502, 503, 504 ), true ),
			);
		}
		if ( ! is_array( $data ) || empty( $data['ok'] ) ) {
			return array( 'ok' => false, 'error' => 'پاسخ ERP نامعتبر است.', 'transport' => false );
		}
		$results = isset( $data['results'] ) && is_array( $data['results'] ) ? $data['results'] : array();
		if ( ! empty( $results ) && is_array( $results[0] ) && isset( $results[0]['ok'] ) && empty( $results[0]['ok'] ) ) {
			$msg = ! empty( $results[0]['error'] ) ? (string) $results[0]['error'] : 'ERP سفارش را نپذیرفت.';
			return array( 'ok' => false, 'error' => $msg, 'transport' => false );
		}
		return array( 'ok' => true );
	}

	private static function mark_row_acked( $id ) {
		global $wpdb;
		$table = self::table();
		$now   = current_time( 'mysql' );
		$wpdb->query(
			$wpdb->prepare(
				"UPDATE {$table} SET status = 'acked', payload = '', acked_at = %s, updated_at = %s, last_error = NULL WHERE id = %d",
				$now,
				$now,
				(int) $id
			)
		);
	}

	private static function mark_row_failed( $id, $message ) {
		global $wpdb;
		$table = self::table();
		$wpdb->query(
			$wpdb->prepare(
				"UPDATE {$table} SET attempts = attempts + 1, last_error = %s, updated_at = %s WHERE id = %d AND status = 'pending'",
				self::substr_safe( (string) $message, 0, 490 ),
				current_time( 'mysql' ),
				(int) $id
			)
		);
	}

	private static function pending_count() {
		global $wpdb;
		$table = self::table();
		$count = $wpdb->get_var( "SELECT COUNT(*) FROM {$table} WHERE status = 'pending'" );
		return (int) $count;
	}

	/* ---------------------------------------------------------------------
	 * Signed REST endpoints (ERP -> WP on demand)
	 * ------------------------------------------------------------------ */

	public static function register_rest_routes() {
		register_rest_route(
			'netkade-erp/v1',
			'/ping',
			array(
				'methods'             => 'GET',
				'callback'            => array( __CLASS__, 'rest_ping' ),
				'permission_callback' => array( __CLASS__, 'verify_request' ),
			)
		);
		register_rest_route(
			'netkade-erp/v1',
			'/orders',
			array(
				'methods'             => 'GET',
				'callback'            => array( __CLASS__, 'rest_orders' ),
				'permission_callback' => array( __CLASS__, 'verify_request' ),
			)
		);
		register_rest_route(
			'netkade-erp/v1',
			'/ack',
			array(
				'methods'             => 'POST',
				'callback'            => array( __CLASS__, 'rest_ack' ),
				'permission_callback' => array( __CLASS__, 'verify_request' ),
			)
		);
		// Historical Gravity Forms entries (for the ERP «import from a date» tool). Read-only.
		register_rest_route(
			'netkade-erp/v1',
			'/entries',
			array(
				'methods'             => 'GET',
				'callback'            => array( __CLASS__, 'rest_entries' ),
				'permission_callback' => array( __CLASS__, 'verify_request' ),
			)
		);
	}

	/**
	 * Page through the historical entries of one Gravity Forms form (oldest first).
	 * Query: form_id (required), page (1-based), per_page (<=50), after/before (Y-m-d, site timezone).
	 * Returns items in the exact shape the live push uses, so the ERP ingests them unchanged.
	 */
	public static function rest_entries( $request ) {
		self::maybe_ensure_table();
		if ( ! class_exists( 'GFAPI' ) ) {
			return new WP_Error( 'nk_erp_no_gf', 'افزونه Gravity Forms فعال نیست.', array( 'status' => 501 ) );
		}
		$form_id = (int) $request->get_param( 'form_id' );
		if ( $form_id <= 0 ) {
			return new WP_Error( 'nk_erp_bad_form', 'شناسه فرم نامعتبر است.', array( 'status' => 400 ) );
		}
		$page = (int) $request->get_param( 'page' );
		if ( $page < 1 ) {
			$page = 1;
		}
		$per_page = (int) $request->get_param( 'per_page' );
		if ( $per_page < 1 || $per_page > 50 ) {
			$per_page = 25;
		}
		$after  = trim( (string) $request->get_param( 'after' ) );
		$before = trim( (string) $request->get_param( 'before' ) );

		$form = GFAPI::get_form( $form_id );
		if ( ! $form ) {
			return new WP_Error( 'nk_erp_no_form', 'فرم پیدا نشد.', array( 'status' => 404 ) );
		}
		$search = array(
			'status' => 'active',
		);
		if ( '' !== $after && preg_match( '/^\d{4}-\d{2}-\d{2}$/', $after ) ) {
			$search['start_date'] = $after . ' 00:00:00';
		}
		if ( '' !== $before && preg_match( '/^\d{4}-\d{2}-\d{2}$/', $before ) ) {
			$search['end_date'] = $before . ' 23:59:59';
		}
		// IMPORTANT: GFAPI::get_entries() signature is (form_id, search, $sorting, $paging).
		// Passing the paging array in the $sorting slot silently drops offset/page_size and
		// makes Gravity Forms return the same first page forever.
		$sorting = array(
			'key'        => 'date_created',
			'direction'  => 'ASC',
			'is_numeric' => false,
		);
		$paging  = array(
			'offset'    => ( ( $page - 1 ) * $per_page ),
			'page_size' => $per_page,
		);
		$total   = (int) GFAPI::count_entries( $form_id, $search );
		$entries = GFAPI::get_entries( $form_id, $search, $sorting, $paging );
		if ( ! is_array( $entries ) ) {
			$entries = array();
		}
		$items = array();
		foreach ( $entries as $entry ) {
			$items[] = self::build_item( $form, $entry, 'import', array() );
		}
		return rest_ensure_response(
			array(
				'ok'       => true,
				'form_id'  => $form_id,
				'page'     => $page,
				'per_page' => $per_page,
				'total'    => $total,
				'has_more' => ( ( $page * $per_page ) < $total ),
				'items'    => $items,
			)
		);
	}

	public static function verify_request( $request ) {
		$settings = self::get_settings();
		if ( empty( $settings['enabled'] ) ) {
			return new WP_Error( 'nk_erp_disabled', 'پل ERP غیرفعال است.', array( 'status' => 503 ) );
		}
		$secret = $settings['secret'];
		if ( '' === $secret ) {
			return new WP_Error( 'nk_erp_no_secret', 'کلید مشترک پل ERP تنظیم نشده است.', array( 'status' => 503 ) );
		}
		$ts  = (string) $request->get_header( 'x_nk_timestamp' );
		$sig = strtolower( (string) $request->get_header( 'x_nk_signature' ) );
		if ( ! preg_match( '/^\d{9,12}$/', $ts ) || ! preg_match( '/^[a-f0-9]{64}$/', $sig ) ) {
			return new WP_Error( 'nk_erp_bad_signature', 'امضای درخواست نامعتبر است.', array( 'status' => 401 ) );
		}
		if ( abs( time() - (int) $ts ) > 300 ) {
			return new WP_Error( 'nk_erp_expired', 'زمان درخواست منقضی شده است.', array( 'status' => 401 ) );
		}
		$method = strtoupper( (string) $request->get_method() );
		if ( 'GET' === $method ) {
			$uri     = isset( $_SERVER['REQUEST_URI'] ) ? (string) wp_unslash( $_SERVER['REQUEST_URI'] ) : '';
			$payload = 'GET.' . $uri;
		} else {
			$payload = (string) $request->get_body();
		}
		$expected = hash_hmac( 'sha256', $ts . '.' . $payload, $secret );
		if ( ! hash_equals( $expected, $sig ) ) {
			return new WP_Error( 'nk_erp_bad_signature', 'امضای درخواست معتبر نیست.', array( 'status' => 401 ) );
		}
		return true;
	}

	public static function rest_ping() {
		self::maybe_ensure_table();
		return rest_ensure_response(
			array(
				'ok'      => true,
				'plugin'  => 'netkade-erp-bridge',
				'version' => self::VERSION,
				'site'    => get_bloginfo( 'name' ),
				'home'    => home_url(),
				'time'    => current_time( 'mysql' ),
				'pending' => self::pending_count(),
			)
		);
	}

	public static function rest_orders( $request ) {
		self::maybe_ensure_table();
		global $wpdb;
		$table = self::table();
		$limit = (int) $request->get_param( 'limit' );
		if ( $limit < 1 || $limit > 50 ) {
			$limit = 25;
		}
		$rows = $wpdb->get_results(
			$wpdb->prepare(
				"SELECT id, form_id, entry_id, event, payload FROM {$table} WHERE status = 'pending' ORDER BY id ASC LIMIT %d",
				$limit + 1
			)
		);
		if ( ! is_array( $rows ) ) {
			$rows = array();
		}
		$has_more = count( $rows ) > $limit;
		if ( $has_more ) {
			$rows = array_slice( $rows, 0, $limit );
		}
		$items  = array();
		$cursor = (int) $request->get_param( 'since_id' );
		$last   = 0;
		foreach ( $rows as $row ) {
			$item = json_decode( (string) $row->payload, true );
			if ( ! is_array( $item ) ) {
				self::mark_row_failed( $row->id, 'ساختار دادهٔ صف نامعتبر است.' );
				continue;
			}
			$items[] = $item;
			$last    = max( $last, (int) $row->id );
		}
		if ( $last > 0 ) {
			$cursor = $last;
		}
		return rest_ensure_response(
			array(
				'ok'       => true,
				'items'    => $items,
				'cursor'   => $cursor,
				'has_more' => $has_more,
				'pending'  => self::pending_count(),
			)
		);
	}

	public static function rest_ack( $request ) {
		self::maybe_ensure_table();
		$params = $request->get_json_params();
		if ( ! is_array( $params ) ) {
			$params = array();
		}
		$items = isset( $params['items'] ) && is_array( $params['items'] ) ? $params['items'] : array();
		if ( empty( $items ) ) {
			return new WP_REST_Response( array( 'ok' => false, 'error' => 'موردی برای تأیید ارسال نشده است.' ), 400 );
		}
		global $wpdb;
		$table = self::table();
		$now   = current_time( 'mysql' );
		$acked = 0;
		foreach ( array_slice( $items, 0, 100 ) as $it ) {
			$fid = is_array( $it ) && isset( $it['form_id'] ) ? (int) $it['form_id'] : 0;
			$eid = is_array( $it ) && isset( $it['entry_id'] ) ? (int) $it['entry_id'] : 0;
			if ( $fid <= 0 || $eid <= 0 ) {
				continue;
			}
			$res = $wpdb->query(
				$wpdb->prepare(
					"UPDATE {$table} SET status = 'acked', payload = '', acked_at = %s, updated_at = %s, last_error = NULL WHERE form_id = %d AND entry_id = %d AND status = 'pending'",
					$now,
					$now,
					$fid,
					$eid
				)
			);
			if ( $res ) {
				$acked += (int) $res;
			}
		}
		return rest_ensure_response( array( 'ok' => true, 'acked' => $acked, 'pending' => self::pending_count() ) );
	}

	/* ---------------------------------------------------------------------
	 * Retention cleanup: anonymize/delete Gravity Forms PII after ERP ack
	 * ------------------------------------------------------------------ */

	public static function cron_cleanup() {
		try {
			self::maybe_ensure_table();
			$settings = self::get_settings();
			$days     = max( 1, min( 365, (int) $settings['retention_days'] ) );
			global $wpdb;
			$table  = self::table();
			$cutoff = wp_date( 'Y-m-d H:i:s', time() - ( $days * DAY_IN_SECONDS ) );
			$pairs  = $wpdb->get_results(
				$wpdb->prepare(
					"SELECT q.form_id, q.entry_id FROM {$table} q
					 WHERE q.status = 'acked' AND q.acked_at IS NOT NULL AND q.acked_at <= %s
					   AND NOT EXISTS (
					     SELECT 1 FROM {$table} p
					     WHERE p.form_id = q.form_id AND p.entry_id = q.entry_id AND p.status = 'pending'
					   )
					 GROUP BY q.form_id, q.entry_id
					 ORDER BY MIN(q.acked_at) ASC
					 LIMIT 100",
					$cutoff
				)
			);
			$done_count = 0;
			$errors     = array();
			if ( is_array( $pairs ) ) {
				foreach ( $pairs as $pair ) {
					$fid = (int) $pair->form_id;
					$eid = (int) $pair->entry_id;
					$ok  = self::cleanup_entry( $fid, $eid, $settings );
					if ( $ok ) {
						$wpdb->delete( $table, array( 'form_id' => $fid, 'entry_id' => $eid ), array( '%d', '%d' ) );
						$done_count++;
					} else {
						$errors[] = '#' . $eid;
					}
				}
			}
			// Housekeeping: remove very old queue rows that no longer need entry work.
			$wpdb->query( $wpdb->prepare( "DELETE FROM {$table} WHERE status = 'acked' AND acked_at IS NOT NULL AND acked_at <= %s", $cutoff ) );
			self::update_status(
				array(
					'last_cleanup_at'    => current_time( 'mysql' ),
					'last_cleanup_count' => $done_count,
					'last_cleanup_error' => empty( $errors ) ? '' : ( 'خطا در پاک‌سازی ورودی‌های ' . implode( ', ', array_slice( $errors, 0, 10 ) ) ),
				)
			);
		} catch ( Throwable $e ) {
			self::update_status(
				array(
					'last_cleanup_at'    => current_time( 'mysql' ),
					'last_cleanup_error' => $e->getMessage(),
				)
			);
			error_log( '[netkade-erp-bridge] cleanup error: ' . $e->getMessage() );
		}
	}

	private static function cleanup_entry( $form_id, $entry_id, $settings ) {
		if ( ! class_exists( 'GFAPI' ) ) {
			return true; // Gravity Forms is not active; nothing left to anonymize in entries.
		}
		$entry = GFAPI::get_entry( $entry_id );
		if ( is_wp_error( $entry ) || ! is_array( $entry ) ) {
			return true; // Entry already removed.
		}
		$mode = ( 'delete' === $settings['cleanup_mode'] ) ? 'delete' : 'anonymize';
		if ( 'delete' === $mode ) {
			$res = GFAPI::delete_entry( $entry_id );
			return ! is_wp_error( $res ) && (bool) $res;
		}

		// Anonymize: overwrite every field value and entry properties with empty values.
		$ok = false;
		if ( method_exists( 'GFAPI', 'update_entry_field' ) ) {
			$ok = true;
			foreach ( $entry as $key => $value ) {
				$key = (string) $key;
				if ( ! preg_match( '/^\d+(\.\d+)?$/', $key ) ) {
					continue;
				}
				$res = GFAPI::update_entry_field( $entry_id, $key, '' );
				if ( is_wp_error( $res ) || false === $res ) {
					$ok = false;
					break;
				}
			}
		}
		if ( $ok ) {
			if ( method_exists( 'GFAPI', 'update_entry_property' ) ) {
				foreach ( array( 'ip' => '', 'source_url' => '', 'user_agent' => '', 'post_id' => 0 ) as $prop => $val ) {
					GFAPI::update_entry_property( $entry_id, $prop, $val );
				}
			}
			if ( function_exists( 'gform_update_meta' ) ) {
				gform_update_meta( $entry_id, 'nk_erp_anonymized', current_time( 'mysql' ) );
			}
			return true;
		}

		// Fallback: delete the entry completely so no personal data remains in Gravity Forms.
		$res = GFAPI::delete_entry( $entry_id );
		return ! is_wp_error( $res ) && (bool) $res;
	}

	/* ---------------------------------------------------------------------
	 * WP-admin settings page
	 * ------------------------------------------------------------------ */

	public static function admin_menu() {
		add_options_page(
			'اتصال به ERP نتکده',
			'اتصال نتکده ERP',
			'manage_options',
			'netkade-erp-bridge',
			array( __CLASS__, 'render_admin' )
		);
	}

	public static function admin_init() {
		self::maybe_upgrade();
		register_setting(
			'nk_erp_bridge',
			self::OPTION,
			array(
				'type'              => 'array',
				'sanitize_callback' => array( __CLASS__, 'sanitize_settings' ),
				'default'           => self::defaults(),
			)
		);
	}

	public static function sanitize_settings( $input ) {
		$old = self::get_settings();
		if ( ! is_array( $input ) ) {
			$input = array();
		}
		$out            = $old;
		$out['enabled'] = empty( $input['enabled'] ) ? 0 : 1;

		$url = isset( $input['erp_url'] ) ? esc_url_raw( trim( (string) $input['erp_url'] ), array( 'https', 'http' ) ) : '';
		if ( '' === $url ) {
			$url = '' !== $old['erp_url'] ? $old['erp_url'] : self::defaults()['erp_url'];
		}
		$out['erp_url'] = rtrim( $url, '/' );

		$secret = isset( $input['secret'] ) ? trim( (string) $input['secret'] ) : '';
		if ( '' !== $secret ) {
			$out['secret'] = $secret; // Blank field keeps the existing secret.
		}
		$out['form_ids']         = isset( $input['form_ids'] ) ? implode( ',', self::parse_id_list( $input['form_ids'] ) ) : '';
		$out['payment_form_ids'] = isset( $input['payment_form_ids'] ) ? implode( ',', self::parse_id_list( $input['payment_form_ids'] ) ) : '';
		$days                    = isset( $input['retention_days'] ) ? (int) $input['retention_days'] : 7;
		$out['retention_days']   = max( 1, min( 365, $days ) );
		$out['cleanup_mode']     = ( isset( $input['cleanup_mode'] ) && 'delete' === $input['cleanup_mode'] ) ? 'delete' : 'anonymize';
		return $out;
	}

	public static function handle_push_now() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( 'دسترسی مجاز نیست.' );
		}
		check_admin_referer( 'nk_erp_bridge_push_now' );
		$res = self::push_queue( 20 );
		$args = array(
			'page'      => 'netkade-erp-bridge',
			'nk_sent'   => isset( $res['sent'] ) ? (int) $res['sent'] : 0,
			'nk_failed' => isset( $res['failed'] ) ? (int) $res['failed'] : 0,
		);
		if ( ! empty( $res['error'] ) ) {
			$args['nk_error'] = rawurlencode( self::substr_safe( (string) $res['error'], 0, 200 ) );
		}
		wp_safe_redirect( add_query_arg( $args, admin_url( 'options-general.php' ) ) );
		exit;
	}

	public static function render_admin() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( 'دسترسی مجاز نیست.' );
		}
		$settings = self::get_settings();
		$status   = self::get_status();
		global $wpdb;
		$table    = self::table();
		$pending  = self::pending_count();
		$acked    = (int) $wpdb->get_var( "SELECT COUNT(*) FROM {$table} WHERE status = 'acked'" );
		$recent   = $wpdb->get_results( "SELECT id, form_id, entry_id, event, status, attempts, last_error, created_at, acked_at FROM {$table} ORDER BY id DESC LIMIT 12" );
		$next_push = wp_next_scheduled( self::CRON_PUSH );
		$next_cleanup = wp_next_scheduled( self::CRON_CLEANUP );
		?>
		<div class="wrap" dir="rtl">
			<h1>اتصال وردپرس به ERP نتکده</h1>
			<p>این افزونه سفارش‌های فرم‌های گرویتی‌فرم را با وب‌هوک امضاشده (HMAC-SHA256) به ERP نتکده ارسال می‌کند، در صورت خطا با WP-Cron دوباره تلاش می‌کند و پس از تأیید ERP و گذشت مهلت نگهداری، اطلاعات شخصی ورودی‌های گرویتی‌فرم را پاک‌سازی می‌کند. در صفحات عادی سایت هیچ اسکریپت، استایل یا کوئری اضافه‌ای اجرا نمی‌شود.</p>

			<?php if ( isset( $_GET['nk_sent'] ) || isset( $_GET['nk_failed'] ) ) : ?>
				<div class="notice notice-success is-dismissible"><p>
					ارسال فوری صف انجام شد: موفق <?php echo esc_html( (string) (int) ( $_GET['nk_sent'] ?? 0 ) ); ?>، ناموفق <?php echo esc_html( (string) (int) ( $_GET['nk_failed'] ?? 0 ) ); ?>.
					<?php if ( ! empty( $_GET['nk_error'] ) ) : ?>پیام خطا: <?php echo esc_html( sanitize_text_field( wp_unslash( (string) $_GET['nk_error'] ) ) ); ?><?php endif; ?>
				</p></div>
			<?php endif; ?>

			<h2>وضعیت</h2>
			<table class="widefat striped" style="max-width:900px">
				<tbody>
					<tr><td>وضعیت پل</td><td><?php echo $settings['enabled'] ? '<span style="color:#15956f">فعال</span>' : '<span style="color:#c24b3e">غیرفعال</span>'; ?></td></tr>
					<tr><td>کلید مشترک امضا (Secret)</td><td><?php echo '' !== $settings['secret'] ? 'ذخیره شده ✓ (برای امنیت نمایش داده نمی‌شود)' : '<span style="color:#c24b3e">تنظیم نشده</span>'; ?></td></tr>
					<tr><td>آدرس ERP</td><td><code><?php echo esc_html( $settings['erp_url'] ); ?></code></td></tr>
					<tr><td>صف در انتظار ارسال</td><td><strong><?php echo esc_html( (string) $pending ); ?></strong> (تأییدشده: <?php echo esc_html( (string) $acked ); ?>)</td></tr>
					<tr><td>آخرین تلاش ارسال</td><td><?php echo esc_html( $status['last_push_at'] ?: '—' ); ?> — موفق: <?php echo esc_html( (string) (int) $status['last_sent'] ); ?>، ناموفق: <?php echo esc_html( (string) (int) $status['last_failed'] ); ?><?php echo $status['last_error'] ? ' — آخرین خطا: ' . esc_html( $status['last_error'] ) : ''; ?></td></tr>
					<tr><td>آخرین پاک‌سازی اطلاعات شخصی</td><td><?php echo esc_html( $status['last_cleanup_at'] ?: '—' ); ?> — تعداد ورودی‌های پاک‌سازی‌شده: <?php echo esc_html( (string) (int) $status['last_cleanup_count'] ); ?><?php echo $status['last_cleanup_error'] ? ' — ' . esc_html( $status['last_cleanup_error'] ) : ''; ?></td></tr>
					<tr><td>زمان‌بندی بعدی WP-Cron</td><td>ارسال مجدد صف: <?php echo esc_html( $next_push ? wp_date( 'Y-m-d H:i:s', $next_push ) : '—' ); ?> — پاک‌سازی: <?php echo esc_html( $next_cleanup ? wp_date( 'Y-m-d H:i:s', $next_cleanup ) : '—' ); ?></td></tr>
				</tbody>
			</table>

			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" style="margin:12px 0 22px">
				<input type="hidden" name="action" value="nk_erp_bridge_push_now">
				<?php wp_nonce_field( 'nk_erp_bridge_push_now' ); ?>
				<?php submit_button( 'ارسال فوری صف به ERP', 'secondary', 'submit', false ); ?>
			</form>

			<form method="post" action="options.php">
				<?php settings_fields( 'nk_erp_bridge' ); ?>
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row">فعال بودن پل</th>
						<td><label><input type="checkbox" name="<?php echo esc_attr( self::OPTION ); ?>[enabled]" value="1" <?php checked( ! empty( $settings['enabled'] ) ); ?>> ارسال سفارش‌ها به ERP فعال باشد</label></td>
					</tr>
					<tr>
						<th scope="row"><label for="nk_erp_url">آدرس ERP</label></th>
						<td>
							<input type="url" class="regular-text" id="nk_erp_url" dir="ltr" name="<?php echo esc_attr( self::OPTION ); ?>[erp_url]" value="<?php echo esc_attr( $settings['erp_url'] ); ?>" placeholder="https://app-netkadeh.apps.teh11.abrhapaas.com">
							<p class="description">آدرس پایهٔ سرور ERP نتکده (بدون اسلش انتهایی).</p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="nk_erp_secret">کلید مشترک امضا (Secret)</label></th>
						<td>
							<input type="password" class="regular-text" id="nk_erp_secret" dir="ltr" autocomplete="new-password" name="<?php echo esc_attr( self::OPTION ); ?>[secret]" value="" placeholder="<?php echo '' !== $settings['secret'] ? 'برای تغییر، کلید جدید را وارد کنید' : 'کلید مشترک را وارد کنید'; ?>">
							<p class="description">باید دقیقاً با متغیر محیطی <code>WP_BRIDGE_SECRET</code> روی سرور ERP یکسان باشد. به دلایل امنیتی مقدار ذخیره‌شده نمایش داده نمی‌شود؛ خالی گذاشتن این کادر یعنی حفظ کلید فعلی.</p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="nk_erp_payment_forms">فرم‌های دارای پرداخت آنلاین (برای پیگیری پرداخت‌نشده)</label></th>
						<td>
							<input type="text" class="regular-text" id="nk_erp_payment_forms" dir="ltr" name="<?php echo esc_attr( self::OPTION ); ?>[payment_form_ids]" value="<?php echo esc_attr( $settings['payment_form_ids'] ); ?>" placeholder="مثلاً 46 یا 46,45">
							<p class="description">شناسهٔ فرم‌هایی که «ثبت فرم بدون پرداخت» آن‌ها باید به‌عنوان سفارش پرداخت‌نشده در صف پیگیری ERP ثبت شود (با کاما جدا کنید). خالی گذاشتن = همهٔ فرم‌ها. سفارش‌های پرداخت‌شدهٔ همهٔ فرم‌ها در هر حالت به ERP ارسال می‌شوند.</p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="nk_erp_forms">محدود کردن به فرم‌های خاص (اختیاری)</label></th>
						<td>
							<input type="text" class="regular-text" id="nk_erp_forms" dir="ltr" name="<?php echo esc_attr( self::OPTION ); ?>[form_ids]" value="<?php echo esc_attr( $settings['form_ids'] ); ?>" placeholder="خالی = همهٔ فرم‌ها">
							<p class="description">در صورت نیاز فقط فرم‌های مشخص‌شده (با کاما جدا شده) به ERP ارسال شوند.</p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="nk_erp_retention">مهلت نگهداری اطلاعات شخصی (روز)</label></th>
						<td>
							<input type="number" min="1" max="365" id="nk_erp_retention" name="<?php echo esc_attr( self::OPTION ); ?>[retention_days]" value="<?php echo esc_attr( (string) $settings['retention_days'] ); ?>">
							<p class="description">پس از تأیید ERP و گذشت این تعداد روز از ارسال، اطلاعات شخصی ورودی گرویتی‌فرم پاک‌سازی (یا حذف) می‌شود. پیش‌فرض: ۷ روز.</p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="nk_erp_cleanup_mode">روش پاک‌سازی ورودی‌های قدیمی</label></th>
						<td>
							<select id="nk_erp_cleanup_mode" name="<?php echo esc_attr( self::OPTION ); ?>[cleanup_mode]">
								<option value="anonymize" <?php selected( $settings['cleanup_mode'], 'anonymize' ); ?>>ناشناس‌سازی (خالی کردن مقادیر فیلدها و اطلاعات IP/مرورگر)</option>
								<option value="delete" <?php selected( $settings['cleanup_mode'], 'delete' ); ?>>حذف کامل ورودی از گرویتی‌فرم</option>
							</select>
							<p class="description">در هر دو حالت سفارش و اطلاعات آن در ERP نتکده باقی می‌ماند.</p>
						</td>
					</tr>
				</table>
				<?php submit_button( 'ذخیره تنظیمات' ); ?>
			</form>

			<h2>آخرین رویدادهای صف</h2>
			<table class="widefat striped" style="max-width:1100px">
				<thead><tr><th>شناسه</th><th>فرم</th><th>ورودی</th><th>رویداد</th><th>وضعیت</th><th>تلاش‌ها</th><th>آخرین خطا</th><th>ثبت</th><th>تأیید ERP</th></tr></thead>
				<tbody>
					<?php if ( is_array( $recent ) && ! empty( $recent ) ) : ?>
						<?php foreach ( $recent as $row ) : ?>
							<tr>
								<td><?php echo esc_html( (string) $row->id ); ?></td>
								<td><?php echo esc_html( (string) $row->form_id ); ?></td>
								<td><?php echo esc_html( (string) $row->entry_id ); ?></td>
								<td><?php echo esc_html( (string) $row->event ); ?></td>
								<td><?php echo esc_html( 'acked' === $row->status ? 'تأییدشده' : 'در انتظار' ); ?></td>
								<td><?php echo esc_html( (string) $row->attempts ); ?></td>
								<td><?php echo esc_html( (string) ( $row->last_error ?: '—' ) ); ?></td>
								<td><?php echo esc_html( (string) $row->created_at ); ?></td>
								<td><?php echo esc_html( (string) ( $row->acked_at ?: '—' ) ); ?></td>
							</tr>
						<?php endforeach; ?>
					<?php else : ?>
						<tr><td colspan="9">هنوز رویدادی ثبت نشده است.</td></tr>
					<?php endif; ?>
				</tbody>
			</table>
		</div>
		<?php
	}
}

register_activation_hook( __FILE__, array( 'NK_ERP_Bridge', 'activate' ) );
register_deactivation_hook( __FILE__, array( 'NK_ERP_Bridge', 'deactivate' ) );
NK_ERP_Bridge::init();
