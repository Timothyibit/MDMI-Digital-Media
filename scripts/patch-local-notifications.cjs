/**
 * Patches @capacitor/local-notifications Android Kotlin sources after npm install
 * so Play Store builds:
 * 1) Never open Android's deactivated "Alarms & reminders" exact-alarm settings screen
 *    (Play Console strips SCHEDULE_EXACT_ALARM / USE_EXACT_ALARM).
 * 2) Use AlarmManager.RTC_WAKEUP with setAndAllowWhileIdle for background/Doze reliability
 *    when the app is closed or cleared.
 * 3) Fire immediate notifications synchronously without going through AlarmManager.
 */

const fs = require('fs');
const path = require('path');

const baseDir = path.resolve(
  __dirname,
  '..',
  'node_modules',
  '@capacitor',
  'local-notifications',
  'android',
  'src',
  'main',
  'kotlin',
  'com',
  'capacitorjs',
  'plugins',
  'localnotifications'
);

if (!fs.existsSync(baseDir)) {
  console.log('[patch-local-notifications] Plugin directory not present; skipping.');
  process.exit(0);
}

// 1. Patch LocalNotificationsPlugin.kt
const pluginPath = path.join(baseDir, 'LocalNotificationsPlugin.kt');
if (fs.existsSync(pluginPath)) {
  let content = fs.readFileSync(pluginPath, 'utf8');
  let changed = false;

  // Prevent doSchedule() from launching ACTION_REQUEST_SCHEDULE_EXACT_ALARM Settings screen
  const exactPromptBlock = `        if (honorExact && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !canScheduleExactAlarms()) {
            startActivityForResult(
                call,
                Intent(ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + activity.packageName)),
                "exactAlarmScheduleCallback"
            )
            return
        }`;
  const exactPromptReplacement = `        // Patched by MDMI: never redirect users to the deactivated Alarms & reminders screen
        if (honorExact && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !canScheduleExactAlarms()) {
            performScheduleNow(call, onlyExisting)
            return
        }`;

  if (content.includes(exactPromptBlock)) {
    content = content.replace(exactPromptBlock, exactPromptReplacement);
    changed = true;
  }

  // Prevent performScheduleNow() from rejecting when exact alarm permission is not held
  const mandatoryRejectBlock = `        if (!onlyExisting && !canScheduleExactAlarms() &&
            localNotifications.any { it.isExactNotification && it.isExactMandatory }
        ) {
            LocalNotificationsError.EXACT_ALARM_PERMISSION_REQUIRED.reject(call)
            return
        }`;
  const mandatoryRejectReplacement = `        // Patched by MDMI: fall back to inexact wakeup alarms instead of rejecting`;

  if (content.includes(mandatoryRejectBlock)) {
    content = content.replace(mandatoryRejectBlock, mandatoryRejectReplacement);
    changed = true;
  }

  // Prevent changeExactNotificationSetting() from launching exact alarm Settings screen
  const changeExactBlock = `    @PluginMethod
    fun changeExactNotificationSetting(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            startActivityForResult(
                call,
                Intent(ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + activity.packageName)),
                "alarmPermissionsCallback"
            )
        } else {
            checkExactNotificationSetting(call)
        }
    }`;
  const changeExactReplacement = `    @PluginMethod
    fun changeExactNotificationSetting(call: PluginCall) {
        // Patched by MDMI: Play Store builds do not request exact alarm permission
        checkExactNotificationSetting(call)
    }`;

  if (content.includes(changeExactBlock)) {
    content = content.replace(changeExactBlock, changeExactReplacement);
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(pluginPath, content, 'utf8');
    console.log('[patch-local-notifications] Patched LocalNotificationsPlugin.kt');
  } else {
    console.log('[patch-local-notifications] LocalNotificationsPlugin.kt already patched or matched.');
  }
}

// 2. Patch LocalNotificationManager.kt
const managerPath = path.join(baseDir, 'LocalNotificationManager.kt');
if (fs.existsSync(managerPath)) {
  let content = fs.readFileSync(managerPath, 'utf8');
  let changed = false;

  // Treat triggers within 2 seconds (or in the past) as immediate notificationManager.notify() calls
  const scheduleCheckOld = `        if (localNotification.isScheduled() && !localNotification.isTriggered() && !isStaleRepeatingAt) {
            triggerScheduledNotification(buildNotification, localNotification)
        }`;
  const scheduleCheckNew = `        val isImmediateAt = schedule?.at != null && schedule.at!!.time <= Date().time + 2000L
        if (localNotification.isScheduled() && !localNotification.isTriggered() && !isStaleRepeatingAt && !isImmediateAt) {
            triggerScheduledNotification(buildNotification, localNotification)
        }`;

  if (content.includes(scheduleCheckOld)) {
    content = content.replace(scheduleCheckOld, scheduleCheckNew);
    changed = true;
  }

  // Upgrade AlarmManager.RTC in setRepeating to AlarmManager.RTC_WAKEUP
  if (content.includes('alarmManager.setRepeating(AlarmManager.RTC,')) {
    content = content.replace(/alarmManager\.setRepeating\(AlarmManager\.RTC,/g, 'alarmManager.setRepeating(AlarmManager.RTC_WAKEUP,');
    changed = true;
  }

  // Always use RTC_WAKEUP + setAndAllowWhileIdle for inexact alarms so Doze mode delivers closed-app reminders
  const setExactOld = `        if (useExact) {
            if (schedule.allowWhileIdle()) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
            } else {
                alarmManager.setExact(AlarmManager.RTC, trigger, pendingIntent)
            }
        } else {
            if (schedule.allowWhileIdle()) {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
            } else {
                alarmManager.set(AlarmManager.RTC, trigger, pendingIntent)
            }
        }`;
  const setExactNew = `        if (useExact) {
            alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
        } else {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
        }`;

  if (content.includes(setExactOld)) {
    content = content.replace(setExactOld, setExactNew);
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(managerPath, content, 'utf8');
    console.log('[patch-local-notifications] Patched LocalNotificationManager.kt');
  } else {
    console.log('[patch-local-notifications] LocalNotificationManager.kt already patched or matched.');
  }
}

// 3. Patch TimedNotificationPublisher.kt
const publisherPath = path.join(baseDir, 'TimedNotificationPublisher.kt');
if (fs.existsSync(publisherPath)) {
  let content = fs.readFileSync(publisherPath, 'utf8');
  let changed = false;

  const rescheduleOld = `        if (wantsExact && canExact) {
            alarmManager.setExact(AlarmManager.RTC, trigger, pendingIntent)
        } else {
            if (wantsExact) {
                Logger.warn("Capacitor/LocalNotification", "Exact alarms not allowed in user settings.  Notification scheduled with non-exact alarm.")
            }
            alarmManager.set(AlarmManager.RTC, trigger, pendingIntent)
        }`;
  const rescheduleNew = `        if (wantsExact && canExact) {
            alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
        } else {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, pendingIntent)
        }`;

  if (content.includes(rescheduleOld)) {
    content = content.replace(rescheduleOld, rescheduleNew);
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(publisherPath, content, 'utf8');
    console.log('[patch-local-notifications] Patched TimedNotificationPublisher.kt');
  } else {
    console.log('[patch-local-notifications] TimedNotificationPublisher.kt already patched or matched.');
  }
}
