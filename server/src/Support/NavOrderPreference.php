<?php

namespace Fleetbase\FleetOps\Support;

/**
 * The console main menu order a user saved by dragging (docs/cc-menu-redesign.md §4), kept in the user's own
 * `users.options` JSON under one key. Only the shape is checked here (group ids and entry ids are short strings);
 * which ids exist is the console's business: it ignores unknown ids and puts new items in their default place.
 */
class NavOrderPreference
{
    public const OPTION_KEY = 'console_nav_order';
    public const MAX_GROUPS = 32;
    public const MAX_ENTRIES = 200;
    public const MAX_ID_LENGTH = 120;

    /**
     * A clean order or null when the payload is not one: {groups: [id...], items: {groupId|'top': [entryId...]}}.
     */
    public static function sanitize($order): ?array
    {
        if (!is_array($order) || !isset($order['groups'], $order['items']) || !is_array($order['groups']) || !is_array($order['items'])) {
            return null;
        }

        $groups = static::ids($order['groups'], static::MAX_GROUPS);
        if ($groups === null) {
            return null;
        }

        $items = [];
        $total = 0;
        foreach ($order['items'] as $group => $entries) {
            if (!is_string($group) || !static::isId($group) || !is_array($entries) || count($items) >= static::MAX_GROUPS + 1) {
                return null;
            }

            $clean = static::ids($entries, static::MAX_ENTRIES);
            if ($clean === null) {
                return null;
            }

            $total += count($clean);
            if ($total > static::MAX_ENTRIES) {
                return null;
            }

            $items[$group] = $clean;
        }

        return ['groups' => $groups, 'items' => $items];
    }

    /** The saved order from a user's options, or null. */
    public static function fromOptions($options): ?array
    {
        if (!is_array($options) || !array_key_exists(static::OPTION_KEY, $options)) {
            return null;
        }

        return static::sanitize($options[static::OPTION_KEY]);
    }

    /** The options with the order set (an array) or removed (null); other keys are kept. */
    public static function withOrder($options, ?array $order): array
    {
        $options = is_array($options) ? $options : [];
        if ($order === null) {
            unset($options[static::OPTION_KEY]);
        } else {
            $options[static::OPTION_KEY] = $order;
        }

        return $options;
    }

    private static function ids(array $list, int $max): ?array
    {
        if (!array_is_list($list) || count($list) > $max) {
            return null;
        }

        $ids = [];
        foreach ($list as $id) {
            if (!is_string($id) || !static::isId($id)) {
                return null;
            }
            $ids[$id] = true;
        }

        return array_keys($ids);
    }

    private static function isId(string $id): bool
    {
        return $id !== '' && strlen($id) <= static::MAX_ID_LENGTH && preg_match('/^[a-z0-9][a-z0-9:._-]*$/', $id) === 1;
    }
}
