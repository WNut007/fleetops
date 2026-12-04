import issueDisplayId from 'dummy/utils/issue-display-id';
import { module, test } from 'qunit';

module('Unit | Utility | issue-display-id', function () {
    test('interim ISS- + first 6 characters of the public id', function (assert) {
        assert.strictEqual(issueDisplayId('issue_ilv9uqk8ot', {}), 'ISS-ILV9UQ');
    });

    test('a real issue_id wins', function (assert) {
        assert.strictEqual(issueDisplayId('issue_ilv9uqk8ot', { issue_id: 'ISS-0003' }), 'ISS-0003');
    });

    test('nothing to show without an id', function (assert) {
        assert.strictEqual(issueDisplayId(null, {}), null);
        assert.strictEqual(issueDisplayId('', null), null);
    });
});
