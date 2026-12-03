### Migration retries leave concurrent reads available

Database setup now verifies the lock wait on the table changed by the pending migration.
